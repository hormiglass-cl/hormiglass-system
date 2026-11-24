-- WhatsApp 1.2d: contingency handoffs routed to one seller, with or without an opportunity.
-- Revision 1.2 handoff.created carries exactly one routing key (crm_opportunity_id or the
-- rotation seller in crm_seller_id, with the customer's phone and optional name). Claims go to
-- the same seller as sales: no claims mapping fan-out. A second 1.2 handoff for a conversation
-- with an open one is a re-escalation: kept against the open handoff and notified again.
-- Revision 1.1 handoffs keep their rules. No opportunity or case is fabricated.
BEGIN;
ALTER TABLE public.whatsapp_handoffs
  ADD COLUMN routed_seller_id uuid REFERENCES public.usuarios(id),
  ADD COLUMN state text NOT NULL DEFAULT 'notified' CHECK (state IN ('notified','acknowledged','resolved')),
  ADD COLUMN state_changed_at timestamptz,
  ADD COLUMN escalates text REFERENCES public.whatsapp_handoffs(external_handoff_id),
  ADD CONSTRAINT whatsapp_handoffs_escalation_check CHECK (escalates IS NULL OR escalates<>external_handoff_id);
-- At most one open 1.2 contingency handoff per conversation; re-escalations hang off it.
-- Deferred: the ingress inserts the row before whatsapp_receive_handoff_12 marks a re-escalation.
ALTER TABLE public.whatsapp_handoffs ADD CONSTRAINT whatsapp_handoffs_one_open_12
  EXCLUDE USING btree (conversation_id WITH =)
  WHERE (protocol_revision='1.2' AND escalates IS NULL AND state<>'resolved' AND kind IN ('commercial','complaint'))
  DEFERRABLE INITIALLY DEFERRED;
CREATE INDEX whatsapp_handoffs_routed_seller_idx ON public.whatsapp_handoffs(routed_seller_id) WHERE routed_seller_id IS NOT NULL;

CREATE FUNCTION pg_temp.patch(source text, old_text text, new_text text) RETURNS text LANGUAGE plpgsql AS $$
BEGIN
  IF position(old_text IN source)=0 OR position(old_text IN substring(source FROM position(old_text IN source)+length(old_text)))>0 THEN
    RAISE EXCEPTION 'whatsapp 1.2d prerequisite function drift';
  END IF;
  RETURN replace(source,old_text,new_text);
END $$;

-- Validates the 1.2 routing keys, fixes the routed seller and handles re-escalation.
-- Raises before any notification, so a rejected event leaves nothing stored.
CREATE FUNCTION public.whatsapp_receive_handoff_12(p_handoff_id text) RETURNS jsonb
LANGUAGE plpgsql SECURITY INVOKER SET search_path=public,pg_temp AS $$
DECLARE
  h public.whatsapp_handoffs%ROWTYPE; open_h public.whatsapp_handoffs%ROWTYPE; d jsonb;
  seller uuid; recipient uuid; notification uuid;
BEGIN
  SELECT * INTO h FROM public.whatsapp_handoffs WHERE external_handoff_id=p_handoff_id FOR UPDATE;
  IF NOT FOUND OR h.protocol_revision IS DISTINCT FROM '1.2' THEN RAISE EXCEPTION 'invalid_event'; END IF;
  d := h.content;
  IF h.kind='operational' THEN
    IF d ?| ARRAY['crm_seller_id','phone','name'] THEN RAISE EXCEPTION 'invalid_event'; END IF;
    RETURN public.whatsapp_complete_handoff(p_handoff_id);
  END IF;
  IF (d ? 'crm_opportunity_id') = (d ? 'crm_seller_id') THEN RAISE EXCEPTION 'invalid_event'; END IF;
  IF d ? 'crm_seller_id' THEN
    IF d->>'crm_seller_id' !~* '^[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$'
      OR coalesce(d->>'phone','') !~ '^\+[1-9][0-9]{7,14}$'
      OR (d ? 'name' AND coalesce(length(trim(d->>'name')),0) NOT BETWEEN 1 AND 200) THEN RAISE EXCEPTION 'invalid_event'; END IF;
    SELECT id INTO seller FROM public.usuarios WHERE id=(d->>'crm_seller_id')::uuid AND activo AND rol IN ('user','admin') FOR SHARE;
    IF NOT FOUND THEN RAISE EXCEPTION 'invalid_seller'; END IF;
  ELSIF d ?| ARRAY['phone','name'] THEN
    RAISE EXCEPTION 'invalid_event';
  END IF;

  SELECT * INTO open_h FROM public.whatsapp_handoffs
    WHERE conversation_id=h.conversation_id AND protocol_revision='1.2' AND escalates IS NULL AND state<>'resolved'
      AND kind IN ('commercial','complaint') AND external_handoff_id<>p_handoff_id FOR UPDATE;
  IF NOT FOUND THEN
    IF seller IS NOT NULL THEN
      UPDATE public.whatsapp_handoffs SET routed_seller_id=seller WHERE external_handoff_id=p_handoff_id;
    END IF;
    RETURN public.whatsapp_complete_handoff(p_handoff_id);
  END IF;

  -- Re-escalation of the open handoff: same routing key, back to the same seller.
  IF (open_h.content->>'crm_seller_id') IS DISTINCT FROM (d->>'crm_seller_id')
    OR (open_h.content->>'crm_opportunity_id') IS DISTINCT FROM (d->>'crm_opportunity_id') THEN
    RAISE EXCEPTION 'identity_conflict';
  END IF;
  UPDATE public.whatsapp_handoffs SET escalates=open_h.external_handoff_id, routed_seller_id=open_h.routed_seller_id
    WHERE external_handoff_id=p_handoff_id;
  -- The open handoff's current recipient: its opportunity's seller when linked, else the routed seller.
  IF open_h.opportunity_id IS NOT NULL THEN
    SELECT u.id INTO recipient FROM public.oportunidades o JOIN public.usuarios u ON u.id=o.asignado_a
      WHERE o.id=open_h.opportunity_id AND u.activo AND u.rol IN ('user','admin') FOR SHARE OF o,u;
  ELSE
    SELECT id INTO recipient FROM public.usuarios WHERE id=open_h.routed_seller_id AND activo AND rol IN ('user','admin') FOR SHARE;
  END IF;
  IF recipient IS NOT NULL AND NOT EXISTS(SELECT 1 FROM public.whatsapp_handoff_notifications WHERE external_handoff_id=p_handoff_id AND usuario_id=recipient) THEN
    notification := gen_random_uuid();
    INSERT INTO public.notificaciones(id,usuario_id,mensaje,tipo,entidad_relacionada,link_url)
      VALUES(notification,recipient,'WhatsApp: el cliente sigue esperando atención ('||(d->>'reason')||').','sistema',
        CASE WHEN open_h.kind='complaint' THEN 'postventa' ELSE 'oportunidad' END,
        CASE WHEN open_h.opportunity_id IS NOT NULL THEN '/ventas/'||open_h.opportunity_id::text ELSE '/conversaciones' END);
    INSERT INTO public.whatsapp_handoff_notifications(external_handoff_id,usuario_id,notification_id) VALUES(p_handoff_id,recipient,notification);
  END IF;
  RETURN jsonb_build_object('external_handoff_id',p_handoff_id,'crm_case_id',open_h.case_id,'crm_opportunity_id',open_h.opportunity_id,
    'status',CASE WHEN open_h.opportunity_id IS NULL THEN 'pending_association' ELSE 'associated' END,
    'routing_status',CASE WHEN recipient IS NULL THEN 'pending_routing' ELSE 'routed' END);
END $$;
REVOKE ALL ON FUNCTION public.whatsapp_receive_handoff_12(text) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.whatsapp_receive_handoff_12(text) TO service_role;

DO $migration$
DECLARE body text;
BEGIN
  -- Completion: 1.2 claims go to the opportunity's seller (no claims mapping); without an
  -- opportunity a routed seller receives the handoff and the link opens the Conversations page.
  SELECT pg_get_functiondef('public.whatsapp_complete_handoff(text,uuid)'::regprocedure) INTO body;
  body := pg_temp.patch(body,$old$IF h.kind='operational' OR h.opportunity_id IS NOT NULL THEN$old$,
    $new$IF h.kind='operational' OR h.opportunity_id IS NOT NULL OR h.routed_seller_id IS NOT NULL THEN$new$);
  body := pg_temp.patch(body,$old$IF h.kind='commercial' THEN
      SELECT u.id INTO seller FROM public.oportunidades o JOIN public.usuarios u ON u.id=o.asignado_a
        WHERE o.id=h.opportunity_id AND u.activo AND u.rol IN ('user','admin') FOR SHARE OF o,u;$old$,
    $new$IF h.kind='commercial' OR (h.protocol_revision='1.2' AND h.kind='complaint') THEN
      IF h.opportunity_id IS NOT NULL THEN
        SELECT u.id INTO seller FROM public.oportunidades o JOIN public.usuarios u ON u.id=o.asignado_a
          WHERE o.id=h.opportunity_id AND u.activo AND u.rol IN ('user','admin') FOR SHARE OF o,u;
      ELSE
        SELECT u.id INTO seller FROM public.usuarios u WHERE u.id=h.routed_seller_id AND u.activo AND u.rol IN ('user','admin') FOR SHARE;
      END IF;$new$);
  body := pg_temp.patch(body,$old$needs_mapping := target_area<>'sales';$old$,
    $new$needs_mapping := target_area<>'sales' AND NOT (h.protocol_revision='1.2' AND h.kind='complaint');$new$);
  body := pg_temp.patch(body,$old$ELSE NULL END);$old$,
    $new$WHEN h.routed_seller_id IS NOT NULL THEN '/conversaciones' ELSE NULL END);$new$);
  body := pg_temp.patch(body,$old$IF (h.kind<>'commercial' OR seller_ready)$old$,
    $new$IF ((h.kind<>'commercial' AND NOT (h.protocol_revision='1.2' AND h.kind='complaint')) OR seller_ready)$new$);
  EXECUTE body;

  -- Ingress: 1.2 handoff.created accepts crm_seller_id, phone and name, and routes through
  -- whatsapp_receive_handoff_12. Revision 1.1 keeps whatsapp_complete_handoff unchanged.
  SELECT pg_get_functiondef('public.whatsapp_receive_event(jsonb,text)'::regprocedure) INTO body;
  body := pg_temp.patch(body,$old$WHEN 'ownership.released' THEN ARRAY['reason'] ELSE ARRAY[]::text[] END;$old$,
    $new$WHEN 'ownership.released' THEN ARRAY['reason']
      WHEN 'handoff.created' THEN ARRAY['crm_seller_id','phone','name'] ELSE ARRAY[]::text[] END;$new$);
  body := pg_temp.patch(body,$old$result := jsonb_build_object('event_id',eid) || public.whatsapp_complete_handoff(d->>'handoff_id');$old$,
    $new$result := jsonb_build_object('event_id',eid) || CASE WHEN revision12 THEN public.whatsapp_receive_handoff_12(d->>'handoff_id')
      ELSE public.whatsapp_complete_handoff(d->>'handoff_id') END;$new$);
  EXECUTE body;
END $migration$;
COMMIT;
