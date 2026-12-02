BEGIN;

ALTER TABLE public.whatsapp_lifecycle_outbox ADD COLUMN blocked_attempt_id uuid,
  ADD CHECK ((status='blocked') = (blocked_attempt_id IS NOT NULL));

CREATE TABLE public.whatsapp_lifecycle_recovery (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  event_id text NOT NULL REFERENCES public.whatsapp_lifecycle_outbox(event_id),
  actor_id uuid NOT NULL,
  blocked_attempt_id uuid NOT NULL,
  error_code text NOT NULL CHECK (error_code IN ('identity_conflict','invalid_seller')),
  reason text NOT NULL CHECK (length(btrim(reason)) BETWEEN 1 AND 500),
  authorized_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
ALTER TABLE public.whatsapp_lifecycle_recovery ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.whatsapp_lifecycle_recovery FROM PUBLIC,anon,authenticated,service_role;

CREATE FUNCTION public.whatsapp_lifecycle_link_confirmed(p_opportunity_id uuid) RETURNS boolean
LANGUAGE sql VOLATILE SET search_path=pg_catalog,pg_temp AS $$
  -- A CRM-first event cannot overtake an unconfirmed original link notice. A real bot lead also
  -- confirms the association. Fixtures/migrated links without a stored notice have no such fence.
  SELECT EXISTS (SELECT 1 FROM public.whatsapp_lead_links WHERE opportunity_id=p_opportunity_id AND revision>0)
    OR NOT EXISTS (SELECT 1 FROM public.whatsapp_crm_outbox WHERE opportunity_id=p_opportunity_id
      AND type='contact.opportunity_linked' AND status NOT IN ('applied','ignored_stale'))
$$;

CREATE FUNCTION public.whatsapp_lifecycle_record(w public.whatsapp_lifecycle_outbox) RETURNS jsonb
LANGUAGE sql VOLATILE SET search_path=pg_catalog,pg_temp AS $$
  SELECT jsonb_build_object('event_id',w.event_id,'opportunity_id',w.opportunity_id,
    'opportunity_version',w.opportunity_version,'type',w.type,'body',w.body,'status',w.status,
    'lease_until',w.lease_until,'blocked_attempt_id',w.blocked_attempt_id,'http_status',w.last_http_status,'error_code',w.error_code,
    'expected_opportunity_version',w.expected_opportunity_version,
    'link_confirmed',public.whatsapp_lifecycle_link_confirmed(w.opportunity_id))
$$;

-- With an opportunity: inspect its first undelivered record, even when leased or blocked.
-- Without one: discover a ready head across streams, without starving streams behind blockers.
CREATE FUNCTION public.whatsapp_lifecycle_head(p_opportunity_id uuid DEFAULT NULL) RETURNS jsonb
LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
  SELECT coalesce((SELECT public.whatsapp_lifecycle_record(w) FROM public.whatsapp_lifecycle_outbox w
    WHERE public.whatsapp_lifecycle_enabled() AND w.status<>'delivered'
      AND CASE WHEN p_opportunity_id IS NOT NULL THEN w.opportunity_id=p_opportunity_id ELSE
        (w.status='pending' OR (w.status='sending' AND w.lease_until<=clock_timestamp()))
          AND public.whatsapp_lifecycle_link_confirmed(w.opportunity_id) AND NOT EXISTS (
            SELECT 1 FROM public.whatsapp_lifecycle_outbox prior WHERE prior.opportunity_id=w.opportunity_id
              AND prior.opportunity_version<w.opportunity_version AND prior.status<>'delivered') END
    ORDER BY CASE WHEN p_opportunity_id IS NOT NULL THEN w.opportunity_version END, w.occurred_at,w.event_id LIMIT 1), 'null'::jsonb)
$$;

CREATE FUNCTION public.whatsapp_lifecycle_claim(p_opportunity_id uuid,p_expected_event_id text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE w public.whatsapp_lifecycle_outbox;
BEGIN
  IF NOT public.whatsapp_lifecycle_enabled() THEN RETURN 'null'; END IF;
  PERFORM 1 FROM public.whatsapp_lifecycle_stream WHERE opportunity_id=p_opportunity_id FOR UPDATE;
  IF NOT FOUND OR NOT public.whatsapp_lifecycle_enabled() THEN RETURN 'null'; END IF;
  SELECT * INTO w FROM public.whatsapp_lifecycle_outbox WHERE opportunity_id=p_opportunity_id AND status<>'delivered'
    ORDER BY opportunity_version LIMIT 1;
  IF NOT FOUND OR w.event_id IS DISTINCT FROM p_expected_event_id OR w.status='blocked'
    OR (w.status='sending' AND w.lease_until>clock_timestamp())
    OR NOT public.whatsapp_lifecycle_link_confirmed(w.opportunity_id) THEN RETURN 'null'; END IF;
  UPDATE public.whatsapp_lifecycle_outbox SET status='sending',claim_token=gen_random_uuid(),lease_until=clock_timestamp()+interval '60 seconds'
    WHERE event_id=w.event_id RETURNING * INTO w;
  RETURN public.whatsapp_lifecycle_record(w)||jsonb_build_object('claim_token',w.claim_token);
END $$;

CREATE FUNCTION public.whatsapp_lifecycle_result(p_event_id text,p_claim_token uuid,p_http_status integer,p_result jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE w public.whatsapp_lifecycle_outbox; oid uuid; expected bigint; next_status text;
  code text := p_result->>'error'; reply text := p_result->>'result';
BEGIN
  SELECT opportunity_id INTO oid FROM public.whatsapp_lifecycle_outbox WHERE event_id=p_event_id;
  PERFORM 1 FROM public.whatsapp_lifecycle_stream WHERE opportunity_id=oid FOR UPDATE;
  SELECT * INTO w FROM public.whatsapp_lifecycle_outbox WHERE event_id=p_event_id;
  IF NOT FOUND OR w.status<>'sending' OR w.claim_token IS DISTINCT FROM p_claim_token THEN RAISE EXCEPTION 'stale_claim'; END IF;
  IF code IS NOT NULL AND code !~ '^[a-z][a-z0-9_]{0,63}$' THEN code := NULL; END IF;
  IF p_result ? 'event_id' AND p_result->>'event_id' IS DISTINCT FROM w.event_id THEN
    next_status := 'blocked'; code := 'invalid_response';
  ELSIF code='invalid_response' THEN
    -- The transport recognized neither availability nor a valid version-gap reply.
    next_status := 'blocked';
  ELSIF p_http_status=200 THEN
    IF reply IN ('applied','duplicate') OR (reply='ignored_stale' AND (w.type='opportunity.quote_sent' OR w.delivered_at IS NOT NULL)) THEN
      next_status := 'delivered'; code := NULL;
    ELSE
      next_status := 'blocked'; code := 'invalid_response';
    END IF;
  ELSIF p_http_status=503 AND code='opportunity_version_gap' THEN
    IF jsonb_typeof(p_result->'expected_opportunity_version')='number'
      AND p_result->>'expected_opportunity_version' ~ '^[1-9][0-9]{0,17}$' THEN
      expected := (p_result->>'expected_opportunity_version')::bigint;
    END IF;
    IF expected = w.opportunity_version THEN
      next_status := 'pending';
    ELSIF expected < w.opportunity_version AND (
      SELECT count(*)=w.opportunity_version-expected FROM public.whatsapp_lifecycle_outbox
        WHERE opportunity_id=oid AND opportunity_version>=expected
          AND opportunity_version<w.opportunity_version AND status='delivered'
    ) THEN
      -- Rewind only to a contiguous locally acknowledged prefix. Replay stored bytes in order.
      UPDATE public.whatsapp_lifecycle_outbox SET status='pending'
        WHERE opportunity_id=oid AND opportunity_version>=expected AND opportunity_version<w.opportunity_version;
      next_status := 'pending';
    ELSE
      next_status := 'blocked';
    END IF;
  ELSIF p_http_status IS NULL OR p_http_status=429 OR p_http_status BETWEEN 500 AND 599 THEN
    next_status := 'pending';
  ELSE
    next_status := 'blocked'; code := coalesce(code,'invalid_response');
  END IF;
  UPDATE public.whatsapp_lifecycle_outbox SET status=next_status,claim_token=NULL,lease_until=NULL,
    blocked_attempt_id=CASE WHEN next_status='blocked' THEN w.claim_token ELSE NULL END,
    delivered_at=CASE WHEN next_status='delivered' THEN clock_timestamp() ELSE delivered_at END,
    last_http_status=p_http_status,error_code=code,expected_opportunity_version=expected
    WHERE event_id=w.event_id RETURNING * INTO w;
  RETURN public.whatsapp_lifecycle_record(w);
END $$;

-- Only succeed after fresh affirmative bot precheck for the immutable body tuple. The server
-- validates the signed interaction and passes the authenticated admin's auth subject, not JSON input.
CREATE FUNCTION public.whatsapp_lifecycle_recover_prechecked(p_actor_auth_id uuid,p_event_id text,p_blocked_attempt_id uuid,p_reason text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE w public.whatsapp_lifecycle_outbox; oid uuid; o public.oportunidades; actor uuid;
BEGIN
  IF NOT public.whatsapp_lifecycle_enabled() THEN RAISE EXCEPTION 'whatsapp_lifecycle_disabled'; END IF;
  IF p_reason IS NULL OR length(btrim(p_reason)) NOT BETWEEN 1 AND 500 THEN RAISE EXCEPTION 'recovery_reason_required'; END IF;
  PERFORM pg_advisory_xact_lock(174931,1);
  IF NOT public.whatsapp_lifecycle_enabled() THEN RAISE EXCEPTION 'whatsapp_lifecycle_disabled'; END IF;
  SELECT opportunity_id INTO oid FROM public.whatsapp_lifecycle_outbox WHERE event_id=p_event_id;
  SELECT * INTO o FROM public.oportunidades WHERE id=oid FOR UPDATE;
  SELECT id INTO actor FROM public.usuarios WHERE auth_id=p_actor_auth_id AND activo AND rol='admin' FOR SHARE;
  IF NOT FOUND THEN RAISE EXCEPTION 'forbidden'; END IF;
  PERFORM 1 FROM public.whatsapp_lifecycle_stream WHERE opportunity_id=oid FOR UPDATE;
  SELECT * INTO w FROM public.whatsapp_lifecycle_outbox WHERE opportunity_id=oid AND status<>'delivered'
    ORDER BY opportunity_version LIMIT 1;
  IF NOT FOUND OR w.event_id IS DISTINCT FROM p_event_id OR w.type<>'opportunity.reopened' OR w.status<>'blocked'
    OR NOT coalesce((w.last_http_status=409 AND w.error_code='identity_conflict')
      OR (w.last_http_status=422 AND w.error_code='invalid_seller'), false) THEN RAISE EXCEPTION 'reconciliation_required'; END IF;
  IF w.blocked_attempt_id IS DISTINCT FROM p_blocked_attempt_id THEN RAISE EXCEPTION 'stale_recovery'; END IF;
  IF o.id IS NULL OR public.whatsapp_lifecycle_contact(o.id) IS DISTINCT FROM w.contact_id THEN
    RAISE EXCEPTION 'contact_mismatch';
  END IF;
  IF public.whatsapp_lifecycle_has_competitor(w.contact_id,o.id) THEN RAISE EXCEPTION 'identity_conflict'; END IF;
  IF o.asignado_a IS DISTINCT FROM w.crm_seller_id THEN RAISE EXCEPTION 'invalid_seller'; END IF;
  PERFORM 1 FROM public.usuarios WHERE id=w.crm_seller_id AND activo AND rol IN ('user','admin') FOR SHARE;
  IF NOT FOUND THEN RAISE EXCEPTION 'invalid_seller'; END IF;
  INSERT INTO public.whatsapp_lifecycle_recovery(event_id,actor_id,blocked_attempt_id,error_code,reason)
    VALUES(w.event_id,actor,w.blocked_attempt_id,w.error_code,btrim(p_reason));
  UPDATE public.whatsapp_lifecycle_outbox SET status='pending',blocked_attempt_id=NULL
    WHERE event_id=w.event_id RETURNING * INTO w;
  RETURN public.whatsapp_lifecycle_record(w);
END $$;

CREATE FUNCTION public.whatsapp_lifecycle_activate() RETURNS integer
LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
DECLARE rec record; seeded integer := 0;
BEGIN
  PERFORM pg_advisory_xact_lock(174931,1);
  IF EXISTS (
    SELECT 1 FROM public.oportunidades o
    WHERE public.whatsapp_lifecycle_contact(o.id) IS NOT NULL
      AND (o.perdida_at IS NOT NULL OR o.estado_pipeline::text IN ('entregada','prod_finalizado','rev_entregado','rev_postventa'))
      AND NOT EXISTS (SELECT 1 FROM public.whatsapp_lead_links l WHERE l.opportunity_id=o.id AND l.revision>0)
      AND EXISTS (SELECT 1 FROM public.whatsapp_crm_outbox c WHERE c.opportunity_id=o.id
        AND c.type='contact.opportunity_linked' AND c.status IN ('sending','retryable'))
  ) THEN
    RAISE EXCEPTION 'unsettled_link_notice';
  END IF;
  FOR rec IN
    SELECT o.id, o.asignado_a, public.whatsapp_lifecycle_contact(o.id) AS contact_id,
      CASE WHEN o.perdida_at IS NOT NULL THEN 'lost' ELSE 'won' END AS outcome
    FROM public.oportunidades o
    WHERE public.whatsapp_lifecycle_contact(o.id) IS NOT NULL
      AND public.whatsapp_lifecycle_link_confirmed(o.id)
      AND NOT EXISTS (SELECT 1 FROM public.whatsapp_lifecycle_stream s WHERE s.opportunity_id=o.id)
      AND (o.perdida_at IS NOT NULL OR o.estado_pipeline::text IN ('entregada','prod_finalizado','rev_entregado','rev_postventa'))
    ORDER BY coalesce(o.perdida_at, clock_timestamp()), o.id
    FOR SHARE OF o
  LOOP
    PERFORM public.whatsapp_lifecycle_enqueue(rec.id, rec.contact_id, rec.asignado_a,
      'opportunity.closed', jsonb_build_object('outcome', rec.outcome), rec.outcome);
    seeded := seeded + 1;
  END LOOP;
  UPDATE public.whatsapp_lifecycle_config SET enabled=true WHERE singleton;
  RETURN seeded;
END $$;

REVOKE ALL ON FUNCTION public.whatsapp_lifecycle_link_confirmed(uuid),public.whatsapp_lifecycle_record(public.whatsapp_lifecycle_outbox),
  public.whatsapp_lifecycle_head(uuid),public.whatsapp_lifecycle_claim(uuid,text),public.whatsapp_lifecycle_result(text,uuid,integer,jsonb),
  public.whatsapp_lifecycle_recover_prechecked(uuid,text,uuid,text),public.whatsapp_lifecycle_activate() FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.whatsapp_lifecycle_head(uuid),public.whatsapp_lifecycle_claim(uuid,text),
  public.whatsapp_lifecycle_result(text,uuid,integer,jsonb),public.whatsapp_lifecycle_recover_prechecked(uuid,text,uuid,text) TO service_role;

COMMIT;
