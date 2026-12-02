BEGIN;

CREATE FUNCTION public.whatsapp_lifecycle_managed_closed(p_opportunity_id uuid) RETURNS boolean
LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
  SELECT CASE WHEN public.whatsapp_lifecycle_enabled() THEN
    public.whatsapp_lifecycle_contact(p_opportunity_id) IS NOT NULL AND public.whatsapp_lifecycle_closed(p_opportunity_id)
  ELSE false END
$$;

CREATE FUNCTION public.whatsapp_lifecycle_require_open(p_opportunity_id uuid) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
  IF public.whatsapp_lifecycle_managed_closed(p_opportunity_id) THEN RAISE EXCEPTION 'opportunity_closed'; END IF;
END $$;

REVOKE ALL ON FUNCTION public.whatsapp_lifecycle_managed_closed(uuid),public.whatsapp_lifecycle_require_open(uuid)
  FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.whatsapp_lifecycle_managed_closed(uuid),public.whatsapp_lifecycle_require_open(uuid),
  public.whatsapp_lifecycle_retire_episode(text) TO service_role;

-- Match the installed definitions exactly. Keep original validation and replay before all new gates.
CREATE OR REPLACE FUNCTION pg_temp.patch(source text, old_text text, new_text text) RETURNS text LANGUAGE plpgsql AS $$
BEGIN
  IF position(old_text IN source)=0 OR position(old_text IN substring(source FROM position(old_text IN source)+length(old_text)))>0 THEN
    RAISE EXCEPTION 'whatsapp lifecycle link prerequisite drift: %',old_text;
  END IF;
  RETURN replace(source,old_text,new_text);
END $$;

DO $migration$
DECLARE definition text;
BEGIN
  SELECT pg_get_functiondef('public.whatsapp_contact_lead_target(text,text,jsonb)'::regprocedure) INTO definition;
  definition := pg_temp.patch(definition,$old$  SELECT * INTO l FROM public.whatsapp_lead_links WHERE external_lead_id=d->>'lead_id';$old$,
    $new$  IF public.whatsapp_lifecycle_enabled() THEN
    IF NOT pg_try_advisory_xact_lock(174931,1) THEN RAISE EXCEPTION 'whatsapp_lifecycle_retry' USING ERRCODE='40001'; END IF;
    IF named IS NOT NULL AND EXISTS (SELECT 1 FROM public.whatsapp_lead_links l2
      JOIN public.whatsapp_contact_conversations x USING (conversation_id)
      WHERE l2.opportunity_id=named AND x.contact_id=p_contact_id) THEN
      PERFORM public.whatsapp_lifecycle_require_open(named);
    END IF;
  END IF;
  SELECT * INTO l FROM public.whatsapp_lead_links WHERE external_lead_id=d->>'lead_id';$new$);
  definition := pg_temp.patch(definition,'WHERE x.contact_id=p_contact_id AND l2.revision=0',
    'WHERE x.contact_id=p_contact_id AND l2.revision=0 AND NOT public.whatsapp_lifecycle_managed_closed(l2.opportunity_id)');
  EXECUTE definition;

  -- 1.3 delegates here after explicit-ID handling. 1.2 and 1.1/1.0 also enter directly.
  SELECT pg_get_functiondef('public.whatsapp_receive_event(jsonb,text)'::regprocedure) INTO definition;
  definition := pg_temp.patch(definition,$old$        customer := l.customer_id; opportunity := l.opportunity_id;$old$,
    $new$        PERFORM public.whatsapp_lifecycle_require_open(l.opportunity_id);
        customer := l.customer_id; opportunity := l.opportunity_id;$new$);
  definition := pg_temp.patch(definition,$old$        IF EXISTS(SELECT 1 FROM public.whatsapp_lead_links WHERE conversation_id=conv) THEN RAISE EXCEPTION 'identity_conflict'; END IF;$old$,
    $new$        PERFORM public.whatsapp_lifecycle_retire_episode(conv);
        IF EXISTS(SELECT 1 FROM public.whatsapp_lead_links l2 WHERE l2.conversation_id=conv AND (
          NOT l2.superseded OR NOT public.whatsapp_lifecycle_enabled() OR NOT EXISTS (
            SELECT 1 FROM public.whatsapp_contact_conversations WHERE conversation_id=conv
          )
        )) THEN RAISE EXCEPTION 'identity_conflict'; END IF;$new$);
  EXECUTE definition;

  -- Direct service helper and seller review RPC must not apply corrections around ingress.
  SELECT pg_get_functiondef('public.whatsapp_apply_lead_fields(text,jsonb,boolean)'::regprocedure) INTO definition;
  definition := pg_temp.patch(definition,$old$  SELECT * INTO STRICT o FROM public.oportunidades WHERE id=l.opportunity_id FOR UPDATE;$old$,
    $new$  IF public.whatsapp_lifecycle_enabled() AND EXISTS (SELECT 1 FROM public.whatsapp_contact_conversations
    WHERE conversation_id=l.conversation_id) THEN
    IF NOT pg_try_advisory_xact_lock(174931,1) THEN RAISE EXCEPTION 'whatsapp_lifecycle_retry' USING ERRCODE='40001'; END IF;
    PERFORM public.whatsapp_lifecycle_require_open(l.opportunity_id);
  END IF;
  SELECT * INTO STRICT o FROM public.oportunidades WHERE id=l.opportunity_id FOR UPDATE;$new$);
  EXECUTE definition;
  SELECT pg_get_functiondef('public.whatsapp_resolve_correction(uuid,text,text,jsonb,boolean)'::regprocedure) INTO definition;
  definition := pg_temp.patch(definition,$old$  PERFORM 1 FROM public.oportunidades WHERE id=l.opportunity_id FOR UPDATE;$old$,
    $new$  IF public.whatsapp_lifecycle_enabled() AND public.whatsapp_lifecycle_contact(l.opportunity_id) IS NOT NULL THEN
    PERFORM public.whatsapp_lifecycle_try_lock();
    PERFORM public.whatsapp_lifecycle_require_open(l.opportunity_id);
  END IF;
  PERFORM 1 FROM public.oportunidades WHERE id=l.opportunity_id FOR UPDATE;$new$);
  EXECUTE definition;

  -- CRM-first candidate/read and create paths share the same closed state.
  SELECT pg_get_functiondef('public.whatsapp_contact_has_open_opportunity(text)'::regprocedure) INTO definition;
  definition := pg_temp.patch(definition,'WHERE x.contact_id=p_contact_id AND o.perdida_at IS NULL',
    'WHERE x.contact_id=p_contact_id AND o.perdida_at IS NULL AND NOT public.whatsapp_lifecycle_managed_closed(o.id)');
  EXECUTE definition;
  SELECT pg_get_functiondef('public.whatsapp_existing_opportunity_context(text,text)'::regprocedure) INTO definition;
  definition := pg_temp.patch(definition,'WHERE conversation_id=p_conversation_id AND NOT superseded',
    'WHERE conversation_id=p_conversation_id AND NOT superseded AND NOT public.whatsapp_lifecycle_managed_closed(opportunity_id)');
  EXECUTE definition;
  SELECT pg_get_functiondef('public.whatsapp_existing_opportunity_link(text,text,uuid)'::regprocedure) INTO definition;
  definition := pg_temp.patch(definition,'  INSERT INTO public.whatsapp_lead_links(',
    '  PERFORM public.whatsapp_lifecycle_retire_episode(p_conversation_id);' || chr(10) || '  INSERT INTO public.whatsapp_lead_links(');
  EXECUTE definition;

  -- New commercial handoffs cannot bind the closed sale. Historical replay, operational routing
  -- and post-sale claims (which intentionally target completed sales) retain their own semantics.
  SELECT pg_get_functiondef('public.whatsapp_complete_handoff(text,uuid)'::regprocedure) INTO definition;
  definition := pg_temp.patch(definition,$old$    opportunity := coalesce(p_opportunity_id,h.opportunity_id,(h.content->>'crm_opportunity_id')::uuid,linked);$old$,
    $new$    IF h.kind='commercial' AND public.whatsapp_lifecycle_managed_closed(linked) THEN linked := NULL; END IF;
    opportunity := coalesce(p_opportunity_id,h.opportunity_id,(h.content->>'crm_opportunity_id')::uuid,linked);
    IF h.kind='commercial' THEN PERFORM public.whatsapp_lifecycle_require_open(opportunity); END IF;$new$);
  EXECUTE definition;
  SELECT pg_get_functiondef('public.whatsapp_receive_handoff_12(text)'::regprocedure) INTO definition;
  definition := pg_temp.patch(definition,$old$  IF (d ? 'crm_opportunity_id') = (d ? 'crm_seller_id') THEN RAISE EXCEPTION 'invalid_event'; END IF;$old$,
    $new$  IF h.kind='commercial' AND public.whatsapp_lifecycle_enabled() AND NOT pg_try_advisory_xact_lock(174931,1) THEN
    RAISE EXCEPTION 'whatsapp_lifecycle_retry' USING ERRCODE='40001';
  END IF;
  IF (d ? 'crm_opportunity_id') = (d ? 'crm_seller_id') THEN RAISE EXCEPTION 'invalid_event'; END IF;$new$);
  -- Anchor on code, not comments: deployed definitions may have been installed without them.
  definition := pg_temp.patch(definition,$old$  IF (open_h.content->>'crm_seller_id') IS DISTINCT FROM (d->>'crm_seller_id')$old$,
    $new$  IF h.kind='commercial' THEN PERFORM public.whatsapp_lifecycle_require_open(open_h.opportunity_id); END IF;
  IF (open_h.content->>'crm_seller_id') IS DISTINCT FROM (d->>'crm_seller_id')$new$);
  EXECUTE definition;
END $migration$;

COMMIT;
