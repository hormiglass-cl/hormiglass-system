BEGIN;

-- Only the migration owner can opt in; a session GUC or service-role request cannot.
CREATE TABLE public.whatsapp_lifecycle_config (
  singleton boolean PRIMARY KEY DEFAULT true CHECK (singleton),
  enabled boolean NOT NULL DEFAULT false
);
INSERT INTO public.whatsapp_lifecycle_config DEFAULT VALUES;

-- No cascading domain FK: history and the bytes remain after domain reconciliation.
CREATE TABLE public.whatsapp_lifecycle_stream (
  opportunity_id uuid PRIMARY KEY,
  version bigint NOT NULL CHECK (version > 0),
  outcome text CHECK (outcome IN ('won','lost'))
);
CREATE TABLE public.whatsapp_lifecycle_outbox (
  opportunity_id uuid NOT NULL REFERENCES public.whatsapp_lifecycle_stream(opportunity_id),
  opportunity_version bigint NOT NULL CHECK (opportunity_version > 0),
  event_id text NOT NULL UNIQUE,
  type text NOT NULL CHECK (type IN ('opportunity.quote_sent','opportunity.closed','opportunity.reopened')),
  contact_id text NOT NULL,
  crm_seller_id uuid,
  occurred_at timestamptz NOT NULL,
  body text NOT NULL,
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','sending','delivered','blocked')),
  claim_token uuid,
  lease_until timestamptz,
  delivered_at timestamptz,
  last_http_status integer,
  error_code text,
  expected_opportunity_version bigint,
  PRIMARY KEY (opportunity_id,opportunity_version),
  CHECK ((status='sending') = (claim_token IS NOT NULL AND lease_until IS NOT NULL))
);
CREATE INDEX whatsapp_lifecycle_pending_idx ON public.whatsapp_lifecycle_outbox(opportunity_id,opportunity_version)
  WHERE status<>'delivered';

-- One transaction-scoped permission consumed by the actual UPDATE trigger. It is not returned
-- to the caller and cannot be manufactured through custom request settings or browser SQL.
CREATE TABLE public.whatsapp_lifecycle_reopen_permit (
  opportunity_id uuid PRIMARY KEY,
  transaction_id xid8 NOT NULL
);
ALTER TABLE public.whatsapp_lifecycle_config ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.whatsapp_lifecycle_stream ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.whatsapp_lifecycle_outbox ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.whatsapp_lifecycle_reopen_permit ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.whatsapp_lifecycle_config,public.whatsapp_lifecycle_stream,public.whatsapp_lifecycle_outbox,
  public.whatsapp_lifecycle_reopen_permit FROM PUBLIC,anon,authenticated,service_role;

CREATE FUNCTION public.whatsapp_lifecycle_enabled() RETURNS boolean
LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
  SELECT coalesce((SELECT enabled FROM public.whatsapp_lifecycle_config WHERE singleton),false)
$$;

CREATE FUNCTION public.whatsapp_lifecycle_contact(p_opportunity_id uuid) RETURNS text
LANGUAGE sql VOLATILE SET search_path=pg_catalog,pg_temp AS $$
  SELECT c.contact_id FROM public.whatsapp_lead_links l
  JOIN public.whatsapp_contact_conversations c USING (conversation_id)
  WHERE l.opportunity_id=p_opportunity_id
$$;

CREATE FUNCTION public.whatsapp_lifecycle_closed(p_opportunity_id uuid) RETURNS boolean
LANGUAGE sql VOLATILE SET search_path=pg_catalog,pg_temp AS $$
  SELECT EXISTS (SELECT 1 FROM public.oportunidades o
    LEFT JOIN public.whatsapp_lifecycle_stream s ON s.opportunity_id=o.id
    WHERE o.id=p_opportunity_id AND (s.outcome IS NOT NULL OR o.perdida_at IS NOT NULL
      OR o.estado_pipeline::text IN ('entregada','prod_finalizado','rev_entregado','rev_postventa')))
$$;

CREATE FUNCTION public.whatsapp_lifecycle_has_competitor(p_contact_id text,p_opportunity_id uuid) RETURNS boolean
LANGUAGE sql VOLATILE SET search_path=pg_catalog,pg_temp AS $$
  SELECT EXISTS (SELECT 1 FROM public.whatsapp_lead_links l
    JOIN public.whatsapp_contact_conversations c USING (conversation_id)
    WHERE c.contact_id=p_contact_id AND l.opportunity_id<>p_opportunity_id
      AND NOT public.whatsapp_lifecycle_closed(l.opportunity_id))
$$;

CREATE FUNCTION public.whatsapp_lifecycle_try_lock() RETURNS void
LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
BEGIN
  -- Triggers may already own an opportunity or quote row. Never wait on a holder that
  -- could be waiting for that row; 40001 rolls back both the transition and its effects.
  IF NOT pg_try_advisory_xact_lock(174931,1) THEN
    RAISE EXCEPTION 'whatsapp_lifecycle_retry' USING ERRCODE='40001';
  END IF;
END $$;

CREATE FUNCTION public.whatsapp_lifecycle_retire_episode(p_conversation_id text) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
  IF NOT public.whatsapp_lifecycle_enabled() THEN RETURN; END IF;
  -- Keep original lead IDs, bot records and corrections; reuse only the current slot.
  PERFORM public.whatsapp_lifecycle_try_lock();
  UPDATE public.whatsapp_lead_links l SET superseded=true
    WHERE l.conversation_id=p_conversation_id AND NOT l.superseded
      AND public.whatsapp_lifecycle_contact(l.opportunity_id) IS NOT NULL
      AND public.whatsapp_lifecycle_closed(l.opportunity_id);
END $$;

CREATE FUNCTION public.whatsapp_lifecycle_enqueue(p_opportunity_id uuid,p_contact_id text,p_seller_id uuid,
  p_type text,p_data jsonb,p_outcome text DEFAULT NULL) RETURNS jsonb
LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
DECLARE seq bigint; eid text := 'crm-'||gen_random_uuid()::text; payload text;
  occurred timestamptz := date_trunc('milliseconds',clock_timestamp());
BEGIN
  INSERT INTO public.whatsapp_lifecycle_stream AS s(opportunity_id,version,outcome)
    VALUES(p_opportunity_id,1,p_outcome)
    ON CONFLICT (opportunity_id) DO UPDATE SET version=s.version+1,outcome=excluded.outcome
    RETURNING version INTO seq;
  payload := jsonb_build_object('schema_version',1,'protocol_revision','1.3','event_id',eid,'type',p_type,
    'occurred_at',to_char(occurred AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
    'data',jsonb_build_object('contact_id',p_contact_id,'crm_opportunity_id',p_opportunity_id,
      'crm_seller_id',p_seller_id,'opportunity_version',seq)||p_data)::text;
  INSERT INTO public.whatsapp_lifecycle_outbox(opportunity_id,opportunity_version,event_id,type,contact_id,
    crm_seller_id,occurred_at,body) VALUES(p_opportunity_id,seq,eid,p_type,p_contact_id,p_seller_id,occurred,payload);
  RETURN jsonb_build_object('opportunity_id',p_opportunity_id,'opportunity_version',seq,'event_id',eid);
END $$;

CREATE FUNCTION public.whatsapp_lifecycle_opportunity_changed() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE cid text; previous_outcome text;
BEGIN
  IF (OLD.perdida_at IS NOT DISTINCT FROM NEW.perdida_at
      AND OLD.estado_pipeline IS NOT DISTINCT FROM NEW.estado_pipeline) OR NOT public.whatsapp_lifecycle_enabled() THEN RETURN NULL; END IF;
  cid := public.whatsapp_lifecycle_contact(NEW.id);
  IF cid IS NULL THEN RETURN NULL; END IF;
  PERFORM public.whatsapp_lifecycle_try_lock();
  cid := public.whatsapp_lifecycle_contact(NEW.id);
  IF cid IS NULL THEN RETURN NULL; END IF;
  SELECT outcome INTO previous_outcome FROM public.whatsapp_lifecycle_stream WHERE opportunity_id=NEW.id;

  IF OLD.perdida_at IS NOT NULL AND NEW.perdida_at IS NULL THEN
    DELETE FROM public.whatsapp_lifecycle_reopen_permit WHERE opportunity_id=NEW.id AND transaction_id=pg_current_xact_id();
    IF NOT FOUND THEN RAISE EXCEPTION 'whatsapp_reopen_precheck_required'; END IF;
    IF NEW.estado_pipeline::text IS DISTINCT FROM 'nueva' OR previous_outcome='won' THEN RAISE EXCEPTION 'not_reopenable'; END IF;
    PERFORM public.whatsapp_lifecycle_enqueue(NEW.id,cid,NEW.asignado_a,'opportunity.reopened','{}');
  ELSIF previous_outcome IS NULL AND OLD.perdida_at IS NULL
    AND coalesce(OLD.estado_pipeline::text,'') NOT IN ('entregada','prod_finalizado','rev_entregado','rev_postventa') THEN
    IF NEW.perdida_at IS NOT NULL THEN
      PERFORM public.whatsapp_lifecycle_enqueue(NEW.id,cid,NEW.asignado_a,'opportunity.closed','{"outcome":"lost"}','lost');
    ELSIF NEW.estado_pipeline::text='entregada' AND OLD.estado_pipeline IS DISTINCT FROM NEW.estado_pipeline THEN
      PERFORM public.whatsapp_lifecycle_enqueue(NEW.id,cid,NEW.asignado_a,'opportunity.closed','{"outcome":"won"}','won');
    END IF;
  END IF;
  RETURN NULL;
END $$;
CREATE TRIGGER zz_whatsapp_lifecycle_opportunity_changed AFTER UPDATE ON public.oportunidades
  FOR EACH ROW EXECUTE FUNCTION public.whatsapp_lifecycle_opportunity_changed();

CREATE FUNCTION public.whatsapp_lifecycle_quote_lock() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
  IF public.whatsapp_lifecycle_enabled() AND (
    (TG_OP<>'INSERT' AND public.whatsapp_lifecycle_contact(OLD.oportunidad_id) IS NOT NULL) OR
    (TG_OP<>'DELETE' AND public.whatsapp_lifecycle_contact(NEW.oportunidad_id) IS NOT NULL)
  ) THEN
    PERFORM public.whatsapp_lifecycle_try_lock();
  END IF;
  IF TG_OP='DELETE' THEN RETURN OLD; END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER whatsapp_lifecycle_quote_lock BEFORE INSERT OR UPDATE OF oportunidad_id,version,estado OR DELETE
  ON public.cotizaciones FOR EACH ROW EXECUTE FUNCTION public.whatsapp_lifecycle_quote_lock();

CREATE FUNCTION public.whatsapp_lifecycle_quote_changed() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE cid text; seller uuid;
BEGIN
  IF NEW.estado::text IS DISTINCT FROM 'enviada' OR OLD.estado::text IS NOT DISTINCT FROM 'enviada'
    OR NOT public.whatsapp_lifecycle_enabled() THEN RETURN NULL; END IF;
  cid := public.whatsapp_lifecycle_contact(NEW.oportunidad_id);
  IF cid IS NULL THEN RETURN NULL; END IF;
  PERFORM public.whatsapp_lifecycle_try_lock();
  cid := public.whatsapp_lifecycle_contact(NEW.oportunidad_id);
  -- The sync trigger ran first (PostgreSQL orders same-kind triggers by name).
  IF cid IS NULL OR public.whatsapp_lifecycle_closed(NEW.oportunidad_id) THEN RETURN NULL; END IF;
  SELECT asignado_a INTO seller FROM public.oportunidades
    WHERE id=NEW.oportunidad_id AND cotizacion_actual_id=NEW.id;
  IF FOUND THEN
    PERFORM public.whatsapp_lifecycle_enqueue(NEW.oportunidad_id,cid,seller,'opportunity.quote_sent',jsonb_build_object('crm_quote_id',NEW.id));
  END IF;
  RETURN NULL;
END $$;
CREATE TRIGGER zz_whatsapp_lifecycle_quote_changed AFTER UPDATE ON public.cotizaciones
  FOR EACH ROW EXECUTE FUNCTION public.whatsapp_lifecycle_quote_changed();

-- Read-only coordinates for the trusted transport. No reservation, receipt or sequence change.
CREATE FUNCTION public.whatsapp_lifecycle_reopen_context(p_actor_auth_id uuid,p_opportunity_id uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE o public.oportunidades; actor public.usuarios; cid text;
BEGIN
  IF NOT public.whatsapp_lifecycle_enabled() THEN RETURN 'null'; END IF;
  SELECT * INTO o FROM public.oportunidades WHERE id=p_opportunity_id;
  cid := public.whatsapp_lifecycle_contact(o.id);
  IF cid IS NULL THEN RETURN 'null'; END IF;
  SELECT * INTO actor FROM public.usuarios WHERE auth_id=p_actor_auth_id AND activo AND rol IN ('user','admin');
  IF NOT FOUND OR (actor.rol<>'admin' AND o.asignado_a IS DISTINCT FROM actor.id) THEN RAISE EXCEPTION 'forbidden'; END IF;
  IF o.asignado_a IS NULL THEN RAISE EXCEPTION 'invalid_seller'; END IF;
  RETURN jsonb_build_object('contact_id',cid,'crm_opportunity_id',o.id,'crm_seller_id',o.asignado_a);
END $$;

-- The trusted caller must obtain signed eligible:true for these exact IDs before calling.
-- A browser-provided actor id is not a credential: pass the authenticated user's auth subject.
CREATE FUNCTION public.whatsapp_lifecycle_reopen_prechecked(p_actor_auth_id uuid,p_opportunity_id uuid,
  p_contact_id text,p_crm_seller_id uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE o public.oportunidades; actor public.usuarios; result jsonb;
BEGIN
  IF NOT public.whatsapp_lifecycle_enabled() THEN RAISE EXCEPTION 'whatsapp_lifecycle_disabled'; END IF;
  PERFORM pg_advisory_xact_lock(174931,1);
  IF NOT public.whatsapp_lifecycle_enabled() THEN RAISE EXCEPTION 'whatsapp_lifecycle_disabled'; END IF;
  SELECT * INTO o FROM public.oportunidades WHERE id=p_opportunity_id FOR UPDATE;
  SELECT * INTO actor FROM public.usuarios WHERE auth_id=p_actor_auth_id AND activo AND rol IN ('user','admin') FOR SHARE;
  IF NOT FOUND OR (actor.rol<>'admin' AND o.asignado_a IS DISTINCT FROM actor.id) THEN RAISE EXCEPTION 'forbidden'; END IF;
  IF o.id IS NULL OR p_contact_id IS NULL OR public.whatsapp_lifecycle_contact(o.id) IS DISTINCT FROM p_contact_id THEN
    RAISE EXCEPTION 'contact_mismatch';
  END IF;
  IF public.whatsapp_lifecycle_has_competitor(p_contact_id,o.id) THEN RAISE EXCEPTION 'identity_conflict'; END IF;
  IF o.asignado_a IS DISTINCT FROM p_crm_seller_id THEN RAISE EXCEPTION 'invalid_seller'; END IF;
  PERFORM 1 FROM public.usuarios WHERE id=p_crm_seller_id AND activo AND rol IN ('user','admin') FOR SHARE;
  IF NOT FOUND THEN RAISE EXCEPTION 'invalid_seller'; END IF;
  IF o.perdida_at IS NULL OR o.estado_pipeline::text IS DISTINCT FROM 'nueva' OR EXISTS (
    SELECT 1 FROM public.whatsapp_lifecycle_stream WHERE opportunity_id=o.id AND outcome='won'
  ) THEN RAISE EXCEPTION 'not_reopenable'; END IF;

  -- Restore this link as the episode's current one. The competitor check guarantees this
  -- only retires an already-closed replacement, never a competing active sale.
  PERFORM public.whatsapp_lifecycle_retire_episode(l.conversation_id)
    FROM public.whatsapp_lead_links l WHERE l.opportunity_id=o.id AND l.superseded;
  UPDATE public.whatsapp_lead_links SET superseded=false WHERE opportunity_id=o.id AND superseded;
  INSERT INTO public.whatsapp_lifecycle_reopen_permit VALUES(o.id,pg_current_xact_id());
  UPDATE public.oportunidades SET perdida_motivo=NULL,perdida_detalle=NULL WHERE id=o.id;
  IF EXISTS (SELECT 1 FROM public.whatsapp_lifecycle_reopen_permit WHERE opportunity_id=o.id) THEN RAISE EXCEPTION 'not_reopenable'; END IF;
  SELECT jsonb_build_object('opportunity_id',w.opportunity_id,'opportunity_version',w.opportunity_version,'event_id',w.event_id)
    INTO STRICT result FROM public.whatsapp_lifecycle_stream s JOIN public.whatsapp_lifecycle_outbox w
      ON w.opportunity_id=s.opportunity_id AND w.opportunity_version=s.version
    WHERE s.opportunity_id=o.id AND w.type='opportunity.reopened' AND w.contact_id=p_contact_id AND w.crm_seller_id=p_crm_seller_id;
  RETURN result;
END $$;

REVOKE ALL ON FUNCTION public.whatsapp_lifecycle_enabled(),public.whatsapp_lifecycle_contact(uuid),
  public.whatsapp_lifecycle_closed(uuid),public.whatsapp_lifecycle_has_competitor(text,uuid),public.whatsapp_lifecycle_try_lock(),
  public.whatsapp_lifecycle_enqueue(uuid,text,uuid,text,jsonb,text),public.whatsapp_lifecycle_opportunity_changed(),
  public.whatsapp_lifecycle_quote_lock(),public.whatsapp_lifecycle_quote_changed(),public.whatsapp_lifecycle_retire_episode(text),
  public.whatsapp_lifecycle_reopen_context(uuid,uuid),public.whatsapp_lifecycle_reopen_prechecked(uuid,uuid,text,uuid)
  FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.whatsapp_lifecycle_enabled(),public.whatsapp_lifecycle_reopen_context(uuid,uuid),
  public.whatsapp_lifecycle_reopen_prechecked(uuid,uuid,text,uuid) TO service_role;

COMMIT;
