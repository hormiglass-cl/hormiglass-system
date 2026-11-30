BEGIN;

ALTER TABLE public.whatsapp_crm_outbox ADD COLUMN existing_opportunity_link boolean NOT NULL DEFAULT false;

-- Reuse only a contact's registered customer and a free, explicitly mapped episode.
CREATE FUNCTION public.whatsapp_existing_opportunity_context(p_contact_id text, p_conversation_id text)
RETURNS public.whatsapp_contacts LANGUAGE plpgsql STABLE SET search_path=pg_catalog,pg_temp AS $$
DECLARE c public.whatsapp_contacts%ROWTYPE;
BEGIN
  IF NOT public.is_active_user() OR public.current_usuario_id() IS NULL OR NOT public.has_role('user') THEN
    RAISE EXCEPTION 'forbidden';
  END IF;
  SELECT k.* INTO c FROM public.whatsapp_contacts k
    JOIN public.whatsapp_contact_conversations e USING (contact_id)
    WHERE k.contact_id=p_contact_id AND e.conversation_id=p_conversation_id;
  IF NOT FOUND OR c.customer_id IS NULL THEN RAISE EXCEPTION 'contact_not_linked'; END IF;
  IF EXISTS (SELECT 1 FROM public.whatsapp_contact_conversations e
    JOIN public.whatsapp_lead_links l USING (conversation_id)
    JOIN public.oportunidades o ON o.id=l.opportunity_id
    WHERE e.contact_id=p_contact_id
      AND ((l.customer_id IS NOT NULL AND l.customer_id<>c.customer_id)
        OR (o.cliente_id IS NOT NULL AND o.cliente_id<>c.customer_id))) THEN
    RAISE EXCEPTION 'ambiguous_customer';
  END IF;
  IF public.whatsapp_contact_has_open_opportunity(p_contact_id)
    OR EXISTS(SELECT 1 FROM public.whatsapp_lead_links WHERE conversation_id=p_conversation_id AND NOT superseded) THEN
    RAISE EXCEPTION 'opportunity_exists';
  END IF;
  IF c.phone IS NULL OR c.phone !~ '^\+[1-9][0-9]{7,14}$' THEN RAISE EXCEPTION 'phone_required'; END IF;
  IF EXISTS (SELECT 1 FROM public.whatsapp_crm_outbox WHERE contact_id=p_contact_id AND type='contact.opportunity_linked'
    AND status='sending' AND updated_at>clock_timestamp()-interval '60 seconds') THEN
    RAISE EXCEPTION 'command_in_progress';
  END IF;
  RETURN c;
END $$;

CREATE FUNCTION public.whatsapp_existing_opportunity_candidates(p_contact_id text,p_conversation_id text)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE c public.whatsapp_contacts := public.whatsapp_existing_opportunity_context(p_contact_id,p_conversation_id);
BEGIN
  RETURN (SELECT coalesce(jsonb_agg(jsonb_build_object('opportunity_id',id,'code',coalesce(codigo,''),'title',titulo)
    ORDER BY codigo,id),'[]'::jsonb) FROM (
    SELECT o.id,o.codigo,o.titulo FROM public.oportunidades o
    JOIN public.usuarios u ON u.id=o.asignado_a AND u.activo AND u.rol IN ('user','admin')
    WHERE o.cliente_id=c.customer_id AND o.perdida_at IS NULL AND o.estado_pipeline::text NOT IN ('entregada','prod_finalizado','rev_entregado','rev_postventa')
      AND (o.asignado_a=public.current_usuario_id() OR public.has_role('admin'))
      AND NOT EXISTS(SELECT 1 FROM public.whatsapp_lead_links l WHERE l.opportunity_id=o.id)
      AND NOT EXISTS(SELECT 1 FROM public.whatsapp_crm_outbox w WHERE w.opportunity_id=o.id AND w.type='contact.opportunity_linked')
    ORDER BY o.codigo,o.id LIMIT 100
  ) candidates);
END $$;

CREATE FUNCTION public.whatsapp_existing_opportunity_link(p_contact_id text,p_conversation_id text,p_opportunity_id uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE c public.whatsapp_contacts%ROWTYPE; o public.oportunidades%ROWTYPE; actor uuid := public.current_usuario_id(); eid text; payload text;
BEGIN
  IF NOT public.is_active_user() OR actor IS NULL OR NOT public.has_role('user') THEN RAISE EXCEPTION 'forbidden'; END IF;
  PERFORM pg_advisory_xact_lock(174931,1);
  PERFORM 1 FROM public.whatsapp_contacts WHERE contact_id=p_contact_id FOR SHARE;
  PERFORM 1 FROM public.whatsapp_contact_conversations WHERE conversation_id=p_conversation_id AND contact_id=p_contact_id FOR SHARE;
  c := public.whatsapp_existing_opportunity_context(p_contact_id,p_conversation_id);
  SELECT * INTO o FROM public.oportunidades WHERE id=p_opportunity_id AND cliente_id=c.customer_id FOR UPDATE;
  IF NOT FOUND OR o.asignado_a IS NULL OR (o.asignado_a<>actor AND NOT public.has_role('admin')) THEN RAISE EXCEPTION 'forbidden'; END IF;
  PERFORM 1 FROM public.usuarios WHERE id=o.asignado_a AND activo AND rol IN ('user','admin') FOR SHARE;
  IF NOT FOUND THEN RAISE EXCEPTION 'forbidden'; END IF;
  IF o.perdida_at IS NOT NULL OR o.estado_pipeline IS NULL OR o.estado_pipeline::text IN ('entregada','prod_finalizado','rev_entregado','rev_postventa')
    OR EXISTS(SELECT 1 FROM public.whatsapp_lead_links WHERE opportunity_id=o.id)
    OR EXISTS(SELECT 1 FROM public.whatsapp_crm_outbox WHERE opportunity_id=o.id AND type='contact.opportunity_linked') THEN
    RAISE EXCEPTION 'opportunity_exists';
  END IF;
  INSERT INTO public.whatsapp_lead_links(external_lead_id,conversation_id,phone,customer_id,opportunity_id,revision,bot_requirement,requirement_hash)
    VALUES('crm-'||o.id::text,p_conversation_id,c.phone,c.customer_id,o.id,0,'{}'::jsonb,encode(sha256(convert_to('{}','UTF8')),'hex'));
  -- Do not let the bot receive an obsolete contact-level link after this new sale.
  -- Preserve the stored event and raw bytes. Fresh in-flight sends were refused above.
  UPDATE public.whatsapp_crm_outbox SET status='abandoned',updated_at=clock_timestamp()
    WHERE contact_id=p_contact_id AND type='contact.opportunity_linked' AND status IN ('retryable','sending');
  eid := 'crm-'||gen_random_uuid()::text;
  payload := format('{"schema_version":1,"protocol_revision":"1.3","event_id":"%s","type":"contact.opportunity_linked","occurred_at":"%s","data":{"contact_id":%s,"crm_opportunity_id":"%s","crm_seller_id":"%s"}}',
    eid,to_char(clock_timestamp() AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS"Z"'),to_json(p_contact_id)::text,o.id,o.asignado_a);
  INSERT INTO public.whatsapp_crm_outbox(event_id,type,contact_id,opportunity_id,actor_id,crm_seller_id,base_version,body,existing_opportunity_link)
    VALUES(eid,'contact.opportunity_linked',p_contact_id,o.id,actor,o.asignado_a,0,payload,true);
  RETURN jsonb_build_object('opportunity_id',o.id,'event_id',eid,'body',payload,'reused',false);
END $$;

-- Existing-sale notices require the same seller/admin scope on resend. Legacy create notices retain their behavior.
CREATE OR REPLACE FUNCTION public.whatsapp_contact_opportunity_notice(p_opportunity_id uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE c public.whatsapp_crm_outbox%ROWTYPE; actor uuid := public.current_usuario_id();
BEGIN
  IF NOT public.is_active_user() OR actor IS NULL OR NOT public.has_role('user') THEN RAISE EXCEPTION 'forbidden'; END IF;
  PERFORM pg_advisory_xact_lock(174931,1);
  SELECT * INTO c FROM public.whatsapp_crm_outbox WHERE opportunity_id=p_opportunity_id AND type='contact.opportunity_linked'
    ORDER BY created_at DESC LIMIT 1 FOR UPDATE;
  IF NOT FOUND OR c.status NOT IN ('retryable','sending') THEN RAISE EXCEPTION 'nothing_to_resend'; END IF;
  IF c.existing_opportunity_link THEN
    PERFORM 1 FROM public.oportunidades o JOIN public.usuarios u ON u.id=o.asignado_a
      WHERE o.id=p_opportunity_id AND o.asignado_a=c.crm_seller_id AND u.activo AND u.rol IN ('user','admin')
        AND (o.asignado_a=actor OR public.has_role('admin')) FOR SHARE OF o,u;
    IF NOT FOUND THEN RAISE EXCEPTION 'forbidden'; END IF;
    IF NOT EXISTS (SELECT 1 FROM public.whatsapp_lead_links l JOIN public.whatsapp_contact_conversations e USING(conversation_id)
      WHERE l.opportunity_id=p_opportunity_id AND NOT l.superseded AND l.revision=0 AND e.contact_id=c.contact_id) THEN
      RAISE EXCEPTION 'nothing_to_resend';
    END IF;
  END IF;
  IF c.status='sending' AND c.updated_at>clock_timestamp()-interval '60 seconds' THEN RAISE EXCEPTION 'command_in_progress'; END IF;
  UPDATE public.whatsapp_crm_outbox SET status='sending',updated_at=clock_timestamp() WHERE event_id=c.event_id;
  RETURN jsonb_build_object('opportunity_id',p_opportunity_id,'event_id',c.event_id,'body',c.body,'reused',true);
END $$;

-- Leave every legacy notice unchanged. Expose only a source tag for new existing-sale notices.
DO $projection$
DECLARE body text := pg_get_functiondef('public.whatsapp_conversations()'::regprocedure);
  previous text := $old$'http_status',w.last_http_status,'error_code',w.error_code) AS notice$old$;
BEGIN
  IF strpos(body,previous)=0 OR strpos(substring(body FROM strpos(body,previous)+length(previous)),previous)>0 THEN
    RAISE EXCEPTION 'whatsapp opportunity notice projection drift';
  END IF;
  EXECUTE replace(body,previous,$new$'http_status',w.last_http_status,'error_code',w.error_code)
       || CASE WHEN w.existing_opportunity_link THEN '{"source":"existing"}'::jsonb ELSE '{}'::jsonb END AS notice$new$);
END $projection$;

REVOKE ALL ON FUNCTION public.whatsapp_existing_opportunity_context(text,text),
  public.whatsapp_existing_opportunity_candidates(text,text),public.whatsapp_existing_opportunity_link(text,text,uuid)
  FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.whatsapp_existing_opportunity_candidates(text,text),
  public.whatsapp_existing_opportunity_link(text,text,uuid) TO authenticated;

COMMIT;
