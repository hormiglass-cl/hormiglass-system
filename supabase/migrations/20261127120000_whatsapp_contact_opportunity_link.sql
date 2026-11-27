-- WhatsApp 1.3 contact.opportunity_linked (CRM -> bot): a seller creates the opportunity from a
-- customer's conversation and the bot is told. The conversation gets the same lead link a bot lead
-- creates, at revision 0 (no bot lead yet), so every opportunity-keyed view and command works as for
-- bot leads. The bot's first lead for that customer takes over the link instead of creating another.
BEGIN;
ALTER TABLE public.whatsapp_crm_outbox
  DROP CONSTRAINT whatsapp_crm_outbox_type_check,
  ADD CONSTRAINT whatsapp_crm_outbox_type_check CHECK (type IN ('chat.take','chat.release','handoff.acknowledged','handoff.resolved','contact.opportunity_linked')),
  DROP CONSTRAINT whatsapp_crm_outbox_contact_target,
  -- A link notice is the only contact event that names its opportunity.
  ADD CONSTRAINT whatsapp_crm_outbox_contact_target CHECK (
    (contact_id IS NULL AND conversation_id IS NOT NULL AND type<>'contact.opportunity_linked') OR
    (contact_id IS NOT NULL AND conversation_id IS NULL AND handoff_id IS NULL
      AND (opportunity_id IS NOT NULL) = (type='contact.opportunity_linked')));
CREATE INDEX whatsapp_crm_outbox_linked_opportunity_idx ON public.whatsapp_crm_outbox(opportunity_id,created_at DESC)
  WHERE type='contact.opportunity_linked';
-- Revision 0: created in the CRM, waiting for the bot's lead; it carries no bot record.
ALTER TABLE public.whatsapp_lead_links
  DROP CONSTRAINT whatsapp_lead_links_revision_check,
  ADD CONSTRAINT whatsapp_lead_links_revision_check CHECK (revision>0 OR (revision=0 AND bot_requirement='{}'::jsonb)),
  DROP CONSTRAINT whatsapp_lead_links_conversation_id_key,
  ADD COLUMN superseded boolean NOT NULL DEFAULT false;
-- Keep the old opportunity, bot lead ID, corrections and episode together. Only the current
-- link participates in episode-based lookups; explicit opportunity/lead lookups retain history.
CREATE UNIQUE INDEX whatsapp_lead_links_current_conversation_idx
  ON public.whatsapp_lead_links(conversation_id) WHERE NOT superseded;

CREATE FUNCTION public.whatsapp_contact_has_open_opportunity(p_contact_id text) RETURNS boolean
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
  SELECT EXISTS(SELECT 1 FROM public.whatsapp_lead_links l
    JOIN public.whatsapp_contact_conversations x ON x.conversation_id=l.conversation_id
    JOIN public.oportunidades o ON o.id=l.opportunity_id
    WHERE x.contact_id=p_contact_id AND o.perdida_at IS NULL
      AND coalesce(o.estado_pipeline::text,'') NOT IN ('entregada','prod_finalizado','rev_entregado','rev_postventa'))
$$;

CREATE FUNCTION public.whatsapp_contact_opportunity_phone(contact_phone text, handoff_phone text, customer_phone text) RETURNS text
LANGUAGE sql IMMUTABLE SET search_path=pg_catalog,pg_temp AS $$
  SELECT phone FROM (VALUES (1,contact_phone),(2,handoff_phone),(3,'+'||regexp_replace(customer_phone,'[^0-9]','','g'))) candidates(priority,phone)
  WHERE phone ~ '^\+[1-9][0-9]{7,14}$' ORDER BY priority LIMIT 1
$$;

-- Preserve unbound handoffs in the current episode, but do not let either sale manage a
-- handoff explicitly bound to the other sale once the episode has historical links.
CREATE FUNCTION public.whatsapp_opportunity_can_manage_episode_handoff(p_opportunity_id uuid,p_handoff_id text) RETURNS boolean
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
  SELECT NOT EXISTS(SELECT 1 FROM public.whatsapp_handoffs h
    JOIN public.whatsapp_lead_links l ON l.opportunity_id=p_opportunity_id AND l.conversation_id=h.conversation_id
    WHERE h.external_handoff_id=p_handoff_id AND h.opportunity_id IS DISTINCT FROM p_opportunity_id
      AND (l.superseded OR EXISTS (SELECT 1 FROM public.whatsapp_lead_links retired
        WHERE retired.conversation_id=h.conversation_id AND retired.superseded AND retired.opportunity_id=h.opportunity_id)))
$$;

-- The receiver's customer match: same phone lock, normalized phone match, ambiguity and RUT rules.
CREATE FUNCTION public.whatsapp_customer_for_phone(p_phone text, p_name text) RETURNS uuid
LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
DECLARE matches integer; customer uuid;
BEGIN
  PERFORM pg_advisory_xact_lock(hashtextextended('whatsapp-phone:'||p_phone,0));
  SELECT count(*), (array_agg(id))[1] INTO matches,customer FROM public.clientes
    WHERE regexp_replace(telefono,'[^0-9]','','g')=substring(p_phone FROM 2);
  IF matches>1 THEN RAISE EXCEPTION 'ambiguous_customer'; END IF;
  IF customer IS NULL THEN
    IF EXISTS(SELECT 1 FROM pg_attribute WHERE attrelid='public.clientes'::regclass AND attname='rut' AND attnotnull AND NOT attisdropped) THEN
      RAISE EXCEPTION 'rut_required';
    END IF;
    INSERT INTO public.clientes(nombre,apellido_razon_social,rut,telefono,tipo_cliente)
      VALUES(p_name,p_name,NULL,p_phone,'natural') RETURNING id INTO customer;
  END IF;
  RETURN customer;
END $$;

-- Same fields as the «Nueva oportunidad» form. The seller is the caller; the customer is the
-- contact's, else matched or created from the contact's name and phone like the receiver does.
CREATE FUNCTION public.whatsapp_contact_opportunity_create(p_conversation_id text, p_title text, p_sale_type text, p_modality text, p_due_date date)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE actor uuid := public.current_usuario_id(); cid text; k public.whatsapp_contacts%ROWTYPE; h public.whatsapp_handoffs;
  title text := btrim(p_title); sale text := coalesce(nullif(btrim(p_sale_type),''),'Instalación');
  phone text; customer_name text; customer_phone text; customer uuid; opportunity uuid := gen_random_uuid(); eid text; payload text;
BEGIN
  IF NOT public.is_active_user() OR actor IS NULL OR NOT public.has_role('user') THEN RAISE EXCEPTION 'forbidden'; END IF;
  IF title IS NULL OR length(title) NOT BETWEEN 1 AND 200 THEN RAISE EXCEPTION 'invalid_title'; END IF;
  IF length(sale)>100 THEN RAISE EXCEPTION 'invalid_sale_type'; END IF;
  IF p_modality IS NULL OR p_modality NOT IN ('solo_material','instalacion') THEN RAISE EXCEPTION 'invalid_modality'; END IF;
  -- Same lock as the receiver and the contact commands.
  PERFORM pg_advisory_xact_lock(174931,1);
  SELECT contact_id INTO cid FROM public.whatsapp_contact_conversations WHERE conversation_id=p_conversation_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'contact_not_linked'; END IF;
  IF public.whatsapp_contact_has_open_opportunity(cid) THEN RAISE EXCEPTION 'opportunity_exists'; END IF;
  SELECT * INTO k FROM public.whatsapp_contacts WHERE contact_id=cid FOR UPDATE;
  h := public.whatsapp_open_handoff(p_conversation_id);
  customer := k.customer_id;
  SELECT c.nombre,c.telefono INTO customer_name,customer_phone FROM public.clientes c WHERE c.id=customer;
  phone := public.whatsapp_contact_opportunity_phone(k.phone,h.content->>'phone',customer_phone);
  IF phone IS NULL THEN RAISE EXCEPTION 'phone_required'; END IF;
  customer_name := coalesce(nullif(btrim(k.name),''),nullif(btrim(h.content->>'name'),''),customer_name,phone);
  IF customer IS NULL THEN
    customer := public.whatsapp_customer_for_phone(phone,customer_name);
    UPDATE public.whatsapp_contacts SET customer_id=customer,updated_at=now() WHERE contact_id=cid;
  END IF;
  INSERT INTO public.oportunidades(id,codigo,titulo,cliente_id,asignado_a,estado_pipeline,origen,tipo_venta,modalidad_requerimiento,fecha_limite)
    VALUES(opportunity,'OP-WA-'||opportunity::text,title,customer,actor,'nueva','WhatsApp',sale,p_modality,p_due_date);
  UPDATE public.whatsapp_lead_links SET superseded=true WHERE conversation_id=p_conversation_id AND NOT superseded;
  INSERT INTO public.whatsapp_lead_links(external_lead_id,conversation_id,phone,customer_id,opportunity_id,revision,bot_requirement,requirement_hash)
    VALUES('crm-'||opportunity::text,p_conversation_id,phone,customer,opportunity,0,'{}'::jsonb,encode(sha256(convert_to('{}','UTF8')),'hex'));
  -- Never retransmit a prior sale's unfinished notice after a new sale is linked, even in
  -- another episode. Retain the immutable event and bytes for reference.
  UPDATE public.whatsapp_crm_outbox SET status='abandoned',updated_at=clock_timestamp()
    WHERE contact_id=cid AND type='contact.opportunity_linked' AND status IN ('retryable','sending');
  eid := 'crm-'||gen_random_uuid()::text;
  payload := format('{"schema_version":1,"protocol_revision":"1.3","event_id":"%s","type":"contact.opportunity_linked","occurred_at":"%s","data":{"contact_id":%s,"crm_opportunity_id":"%s","crm_seller_id":"%s"}}',
    eid,to_char(clock_timestamp() AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS"Z"'),to_json(cid)::text,opportunity,actor);
  INSERT INTO public.whatsapp_crm_outbox(event_id,type,contact_id,opportunity_id,actor_id,crm_seller_id,base_version,body)
    VALUES(eid,'contact.opportunity_linked',cid,opportunity,actor,actor,0,payload);
  RETURN jsonb_build_object('opportunity_id',opportunity,'code','OP-WA-'||opportunity::text,'event_id',eid,'body',payload,'reused',false);
END $$;

-- Resend a notice the bot has not confirmed: same event_id and bytes.
CREATE FUNCTION public.whatsapp_contact_opportunity_notice(p_opportunity_id uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE c public.whatsapp_crm_outbox%ROWTYPE; actor uuid := public.current_usuario_id();
BEGIN
  IF NOT public.is_active_user() OR actor IS NULL OR NOT public.has_role('user') THEN RAISE EXCEPTION 'forbidden'; END IF;
  PERFORM pg_advisory_xact_lock(174931,1);
  SELECT * INTO c FROM public.whatsapp_crm_outbox WHERE opportunity_id=p_opportunity_id AND type='contact.opportunity_linked'
    ORDER BY created_at DESC LIMIT 1 FOR UPDATE;
  IF NOT FOUND OR c.status NOT IN ('retryable','sending') THEN RAISE EXCEPTION 'nothing_to_resend'; END IF;
  -- A send without a recorded result frees itself after 60 seconds, as for chat commands.
  IF c.status='sending' AND c.updated_at>clock_timestamp()-interval '60 seconds' THEN RAISE EXCEPTION 'command_in_progress'; END IF;
  UPDATE public.whatsapp_crm_outbox SET status='sending',updated_at=clock_timestamp() WHERE event_id=c.event_id;
  RETURN jsonb_build_object('opportunity_id',p_opportunity_id,'event_id',c.event_id,'body',c.body,'reused',true);
END $$;

-- Receiver: a 1.3 lead.qualified may carry the crm_opportunity_id the bot learned from the notice.
-- The CRM-created link (revision 0) of that opportunity, or of this conversation when the bot did not
-- name one, takes the bot's lead id and conversation; the 1.2 path then validates and stores the lead
-- as a correction of the existing opportunity (bot values the seller changed wait for review).
CREATE FUNCTION public.whatsapp_contact_lead_target(p_contact_id text, p_conversation_id text, d jsonb) RETURNS void
LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
DECLARE named uuid; l public.whatsapp_lead_links%ROWTYPE;
BEGIN
  IF jsonb_typeof(d->'lead_id') IS DISTINCT FROM 'string' OR d->>'lead_id' !~ '^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$' THEN RAISE EXCEPTION 'invalid_event'; END IF;
  IF d ? 'crm_opportunity_id' THEN
    IF jsonb_typeof(d->'crm_opportunity_id') IS DISTINCT FROM 'string'
      OR d->>'crm_opportunity_id' !~* '^[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$' THEN RAISE EXCEPTION 'invalid_event'; END IF;
    named := (d->>'crm_opportunity_id')::uuid;
  END IF;
  SELECT * INTO l FROM public.whatsapp_lead_links WHERE external_lead_id=d->>'lead_id';
  IF FOUND THEN
    IF named IS NOT NULL AND l.opportunity_id<>named THEN RAISE EXCEPTION 'identity_conflict'; END IF;
    RETURN;
  END IF;
  SELECT l2.* INTO l FROM public.whatsapp_lead_links l2 JOIN public.whatsapp_contact_conversations x ON x.conversation_id=l2.conversation_id
    WHERE x.contact_id=p_contact_id AND l2.revision=0
      AND (l2.opportunity_id=named OR (named IS NULL AND l2.conversation_id=p_conversation_id AND NOT l2.superseded))
    FOR UPDATE OF l2;
  IF NOT FOUND THEN
    IF named IS NOT NULL THEN RAISE EXCEPTION 'invalid_opportunity'; END IF;
    RETURN;
  END IF;
  IF l.conversation_id<>p_conversation_id AND (l.superseded
    OR EXISTS(SELECT 1 FROM public.whatsapp_lead_links WHERE conversation_id=p_conversation_id AND NOT superseded)) THEN
    RAISE EXCEPTION 'identity_conflict';
  END IF;
  UPDATE public.whatsapp_lead_links SET external_lead_id=d->>'lead_id',conversation_id=p_conversation_id,phone=coalesce(d->>'phone',l.phone)
    WHERE external_lead_id=l.external_lead_id;
END $$;

REVOKE ALL ON FUNCTION public.whatsapp_customer_for_phone(text,text),
  public.whatsapp_contact_has_open_opportunity(text),public.whatsapp_contact_opportunity_phone(text,text,text),
  public.whatsapp_opportunity_can_manage_episode_handoff(uuid,text),
  public.whatsapp_contact_opportunity_create(text,text,text,text,date),public.whatsapp_contact_opportunity_notice(uuid),
  public.whatsapp_contact_lead_target(text,text,jsonb) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.whatsapp_contact_opportunity_create(text,text,text,text,date),
  public.whatsapp_contact_opportunity_notice(uuid) TO authenticated;
GRANT EXECUTE ON FUNCTION public.whatsapp_contact_lead_target(text,text,jsonb),
  public.whatsapp_opportunity_can_manage_episode_handoff(uuid,text) TO service_role;

-- Amend the existing RPCs in place: retain their grants and every other behavior.
CREATE OR REPLACE FUNCTION pg_temp.patch(source text, old_text text, new_text text) RETURNS text LANGUAGE plpgsql AS $$
BEGIN
  IF position(old_text IN source)=0 OR position(old_text IN substring(source FROM position(old_text IN source)+length(old_text)))>0 THEN
    RAISE EXCEPTION 'whatsapp contact opportunity prerequisite function drift: %',old_text;
  END IF;
  RETURN replace(source,old_text,new_text);
END $$;
DO $migration$
DECLARE body text;
BEGIN
  -- The notice is not a chat command: it neither blocks, is abandoned by, nor shows as one.
  SELECT pg_get_functiondef('public.whatsapp_contact_chat_prepare(text,text,text,uuid)'::regprocedure) INTO body;
  body := pg_temp.patch(body,'WHERE o.handoff_id IS NULL',$new$WHERE o.handoff_id IS NULL AND o.type<>'contact.opportunity_linked'$new$);
  body := pg_temp.patch(body,$old$    WHERE contact_id=p_contact_id AND status IN ('retryable','sending');$old$,
    $new$    WHERE contact_id=p_contact_id AND status IN ('retryable','sending') AND type<>'contact.opportunity_linked';$new$);
  EXECUTE body;
  SELECT pg_get_functiondef('public.whatsapp_contact_chat_state(text,jsonb,boolean)'::regprocedure) INTO body;
  body := pg_temp.patch(body,'WHERE contact_id=p_contact_id ORDER BY created_at DESC',
    $new$WHERE contact_id=p_contact_id AND type<>'contact.opportunity_linked' ORDER BY created_at DESC$new$);
  EXECUTE body;

  -- Result: 200 applied|duplicate confirms the notice (no ownership change); 409/422 reject with the
  -- bot's code; 503 or no answer stays retryable. Same validation, filtering and outbox write.
  SELECT pg_get_functiondef('public.whatsapp_chat_command_result(text,integer,jsonb,integer)'::regprocedure) INTO body;
  body := pg_temp.patch(body,'IF p_http_status=200 AND c.handoff_id IS NOT NULL THEN',
    $new$IF p_http_status=200 AND (c.handoff_id IS NOT NULL OR c.type='contact.opportunity_linked') THEN$new$);
  body := pg_temp.patch(body,$old$  IF new_status='applied' AND c.contact_id IS NOT NULL THEN$old$,
    $new$  IF new_status='applied' AND c.type='contact.opportunity_linked' THEN
    NULL;
  ELSIF new_status='applied' AND c.contact_id IS NOT NULL THEN$new$);
  EXECUTE body;

  -- A CRM-created link has no bot lead to show.
  SELECT pg_get_functiondef('public.whatsapp_lead_panel(uuid)'::regprocedure) INTO body;
  body := pg_temp.patch(body,'IF NOT FOUND THEN RETURN NULL; END IF;','IF NOT FOUND OR l.revision=0 THEN RETURN NULL; END IF;');
  EXECUTE body;

  -- Do not infer that the assignee of one sale can manage the other's explicit handoff.
  SELECT pg_get_functiondef('public.whatsapp_handoff_command(uuid,text)'::regprocedure) INTO body;
  body := pg_temp.patch(body,'IF h.external_handoff_id IS NULL THEN',
    'IF h.external_handoff_id IS NULL OR NOT public.whatsapp_opportunity_can_manage_episode_handoff(p_opportunity_id,h.external_handoff_id) THEN');
  EXECUTE body;
  SELECT pg_get_functiondef('public.whatsapp_chat_state(uuid)'::regprocedure) INTO body;
  body := pg_temp.patch(body,'handoff := public.whatsapp_handoff_summary(l.conversation_id);',
    $new$handoff := public.whatsapp_handoff_summary(l.conversation_id);
    IF NOT public.whatsapp_opportunity_can_manage_episode_handoff(p_opportunity_id,handoff->>'handoff_id') THEN handoff := NULL; END IF;$new$);
  EXECUTE body;
  SELECT pg_get_functiondef('public.whatsapp_contact_ack_target(text,uuid,uuid)'::regprocedure) INTO body;
  body := pg_temp.patch(body,'IF NOT FOUND THEN RETURN NULL; END IF;',
    'IF NOT FOUND OR NOT public.whatsapp_opportunity_can_manage_episode_handoff(p_opportunity_id,h.external_handoff_id) THEN RETURN NULL; END IF;');
  EXECUTE body;

  -- Explicit handoffs can still name the historical sale on this episode. An unkeyed handoff
  -- resolves against the one current link; an unrelated opportunity remains a conflict.
  SELECT pg_get_functiondef('public.whatsapp_complete_handoff(text,uuid)'::regprocedure) INTO body;
  body := pg_temp.patch(body,'WHERE conversation_id=h.conversation_id;',
    $new$WHERE conversation_id=h.conversation_id AND NOT superseded;
    IF EXISTS(SELECT 1 FROM public.whatsapp_lead_links WHERE conversation_id=h.conversation_id AND superseded
      AND opportunity_id=coalesce(p_opportunity_id,h.opportunity_id,(h.content->>'crm_opportunity_id')::uuid)) THEN
      linked := coalesce(p_opportunity_id,h.opportunity_id,(h.content->>'crm_opportunity_id')::uuid);
    END IF;$new$);
  EXECUTE body;
  SELECT pg_get_functiondef('public.whatsapp_receive_event(jsonb,text)'::regprocedure) INTO body;
  body := pg_temp.patch(body,'SELECT opportunity_id INTO opportunity FROM public.whatsapp_lead_links WHERE conversation_id=conv;',
    'SELECT opportunity_id INTO opportunity FROM public.whatsapp_lead_links WHERE conversation_id=conv AND NOT superseded;');
  EXECUTE body;
  -- The compact SQL harness does not install the optional Realtime trigger migration.
  IF to_regprocedure('public.whatsapp_message_signal()') IS NOT NULL THEN
    SELECT pg_get_functiondef('public.whatsapp_message_signal()'::regprocedure) INTO body;
    body := pg_temp.patch(body,'WHERE conversation_id=NEW.conversation_id;',
      'WHERE conversation_id=NEW.conversation_id AND NOT superseded;');
    EXECUTE body;
  END IF;

  -- Enrich only the existing mapped rows, and only for the active seller/admin role that
  -- can create or resend. Not a new contacts directory. Never expose outbox payloads or IDs.
  SELECT pg_get_functiondef('public.whatsapp_conversations()'::regprocedure) INTO body;
  body := pg_temp.patch(body,$old$LEFT JOIN public.usuarios h ON h.id = w.crm_seller_id
    UNION ALL$old$,$new$LEFT JOIN public.usuarios h ON h.id = w.crm_seller_id
    WHERE NOT l.superseded
    UNION ALL$new$);
  body := pg_temp.patch(body,'  ) q),', $new$  ) base
  LEFT JOIN public.whatsapp_contact_conversations x ON x.conversation_id=base.row->>'conversation_id' AND public.has_role('user')
  LEFT JOIN public.whatsapp_contacts k ON k.contact_id=x.contact_id
  LEFT JOIN public.clientes customer ON customer.id=k.customer_id
  LEFT JOIN LATERAL (
    SELECT jsonb_build_object('status',CASE WHEN w.status='sending' THEN 'unrecorded' ELSE w.status END,
      'http_status',w.last_http_status,'error_code',w.error_code) AS notice
    FROM public.whatsapp_crm_outbox w
    WHERE w.type='contact.opportunity_linked' AND w.contact_id=k.contact_id
      AND w.opportunity_id=(base.row->>'opportunity_id')::uuid AND w.status<>'abandoned'
    ORDER BY w.created_at DESC LIMIT 1
  ) pending ON true
  CROSS JOIN LATERAL (SELECT CASE WHEN k.contact_id IS NULL THEN base.row ELSE base.row
    || jsonb_build_object('opportunity_link',jsonb_build_object('can_create',NOT public.whatsapp_contact_has_open_opportunity(k.contact_id),
      'notice',pending.notice))
    || jsonb_strip_nulls(jsonb_build_object(
      'phone',coalesce(base.row->>'phone',public.whatsapp_contact_opportunity_phone(k.phone,NULL,customer.telefono)),
      'contact_name',coalesce(base.row->>'contact_name',nullif(btrim(k.name),''),customer.nombre))) END AS projected) q),$new$);
  body := pg_temp.patch(body,'jsonb_agg(row ORDER BY', 'jsonb_agg(projected ORDER BY');
  EXECUTE body;

  SELECT pg_get_functiondef('public.whatsapp_receive_event_13(jsonb,text)'::regprocedure) INTO body;
  body := pg_temp.patch(body,$old$    stripped := d - CASE WHEN typ='lead.qualified'$old$,
    $new$    IF typ='lead.qualified' THEN
      PERFORM public.whatsapp_contact_lead_target(cid,conv,d);
      d := d - 'crm_opportunity_id';
    END IF;
    stripped := d - CASE WHEN typ='lead.qualified'$new$);
  EXECUTE body;
END $migration$;
COMMIT;
