-- WhatsApp 1.2d: a handed-off conversation without a linked opportunity is identified by the
-- bot's conversation_id. Its chat state, chat.take / chat.release, message.send and history work
-- by conversation. Taking, releasing and sending are for the open 1.2 handoff's routed seller or an
-- admin only; state and history read like the opportunity path (any active user). Outbound data
-- carries conversation_id instead of crm_opportunity_id; everything else (outbox, bytes, retries,
-- result recording) is the opportunity path's. Opportunity-keyed functions are unchanged. The
-- Conversations list adds these conversations, and their seller notifications select them.
BEGIN;
ALTER TABLE public.whatsapp_crm_outbox ALTER COLUMN opportunity_id DROP NOT NULL;
ALTER TABLE public.whatsapp_message_send_intents ALTER COLUMN opportunity_id DROP NOT NULL;

-- The open 1.2 contingency handoff of a conversation with no lead link (at most one, see
-- whatsapp_handoffs_one_open_12). Null when the conversation has a linked opportunity.
CREATE FUNCTION public.whatsapp_conversation_handoff(p_conversation_id text) RETURNS public.whatsapp_handoffs
LANGUAGE sql STABLE SET search_path=public,pg_temp AS $$
  SELECT h.* FROM public.whatsapp_handoffs h
  WHERE h.conversation_id=p_conversation_id AND h.protocol_revision='1.2' AND h.escalates IS NULL AND h.state<>'resolved'
    AND h.kind IN ('commercial','complaint')
    AND NOT EXISTS(SELECT 1 FROM public.whatsapp_lead_links l WHERE l.conversation_id=h.conversation_id)
$$;
REVOKE ALL ON FUNCTION public.whatsapp_conversation_handoff(text) FROM PUBLIC,anon,authenticated,service_role;

-- Same shape and rules as whatsapp_chat_state; the routed seller stands for the assigned seller.
CREATE FUNCTION public.whatsapp_conversation_chat_state(p_conversation_id text) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE h public.whatsapp_handoffs; st public.whatsapp_ownership%ROWTYPE;
  c public.whatsapp_crm_outbox%ROWTYPE; actor uuid := public.current_usuario_id();
  is_admin boolean := public.current_rol()='admin'; holder uuid; last_command jsonb;
BEGIN
  IF NOT public.is_active_user() OR actor IS NULL THEN RAISE EXCEPTION 'forbidden'; END IF;
  h := public.whatsapp_conversation_handoff(p_conversation_id);
  IF h.external_handoff_id IS NULL THEN RETURN NULL; END IF;
  SELECT * INTO st FROM public.whatsapp_ownership WHERE conversation_id=h.conversation_id;
  SELECT * INTO c FROM public.whatsapp_crm_outbox WHERE conversation_id=h.conversation_id ORDER BY created_at DESC LIMIT 1;
  IF FOUND THEN
    IF c.last_response->>'holder_crm_seller_id' ~* '^[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$' THEN
      holder := (c.last_response->>'holder_crm_seller_id')::uuid;
    END IF;
    last_command := jsonb_build_object('type',c.type,'status',c.status,'http_status',c.last_http_status,
      'error_code',c.error_code,'holder_crm_seller_id',holder,
      'holder_name',(SELECT nombre FROM public.usuarios WHERE id=holder),'updated_at',c.updated_at);
  END IF;
  RETURN jsonb_build_object('ownership_version',coalesce(st.version,0),'owner',coalesce(st.owner,'bot'),
    'source',st.source,'holder_crm_seller_id',st.crm_seller_id,
    'holder_name',(SELECT nombre FROM public.usuarios WHERE id=st.crm_seller_id),
    'can_take',public.has_role('user') AND (is_admin OR h.routed_seller_id=actor)
      AND NOT (st.owner IS NOT DISTINCT FROM 'human' AND st.crm_seller_id IS NOT DISTINCT FROM actor),
    'can_release',public.has_role('user') AND st.owner IS NOT DISTINCT FROM 'human' AND st.crm_seller_id IS NOT NULL
      AND (is_admin OR st.crm_seller_id=actor),
    'last_command',last_command);
END $$;

-- Same decisions and outbox as whatsapp_chat_command. The integration lock serializes it with
-- the receiver, so a lead.qualified linking the conversation cannot interleave with the check.
CREATE FUNCTION public.whatsapp_conversation_chat_command(p_conversation_id text, p_type text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE h public.whatsapp_handoffs; st public.whatsapp_ownership%ROWTYPE;
  c public.whatsapp_crm_outbox%ROWTYPE; actor uuid := public.current_usuario_id();
  is_admin boolean := public.current_rol()='admin'; seller uuid; base integer; eid text; payload text;
BEGIN
  IF NOT public.is_active_user() OR actor IS NULL OR NOT public.has_role('user') THEN RAISE EXCEPTION 'forbidden'; END IF;
  IF p_type IS NULL OR p_type NOT IN ('chat.take','chat.release') THEN RAISE EXCEPTION 'invalid_command'; END IF;
  PERFORM pg_advisory_xact_lock(174931,1);
  h := public.whatsapp_conversation_handoff(p_conversation_id);
  IF h.external_handoff_id IS NULL THEN RAISE EXCEPTION 'chat_not_linked'; END IF;
  SELECT * INTO st FROM public.whatsapp_ownership WHERE conversation_id=h.conversation_id;
  base := coalesce(st.version,0);
  IF p_type='chat.take' THEN
    IF NOT (is_admin OR h.routed_seller_id IS NOT DISTINCT FROM actor) THEN RAISE EXCEPTION 'forbidden'; END IF;
    IF st.owner IS NOT DISTINCT FROM 'human' AND st.crm_seller_id IS NOT DISTINCT FROM actor THEN RAISE EXCEPTION 'already_holder'; END IF;
    seller := actor;
  ELSE
    IF st.owner IS DISTINCT FROM 'human' OR st.crm_seller_id IS NULL THEN RAISE EXCEPTION 'chat_not_taken'; END IF;
    IF NOT (is_admin OR st.crm_seller_id=actor) THEN RAISE EXCEPTION 'not_holder'; END IF;
    seller := st.crm_seller_id;
  END IF;
  IF EXISTS (SELECT 1 FROM public.whatsapp_crm_outbox WHERE conversation_id=h.conversation_id
      AND status='sending' AND updated_at>clock_timestamp()-interval '60 seconds') THEN
    RAISE EXCEPTION 'command_in_progress';
  END IF;
  SELECT * INTO c FROM public.whatsapp_crm_outbox WHERE conversation_id=h.conversation_id
    AND status IN ('retryable','sending') AND type=p_type AND crm_seller_id=seller AND base_version=base
    ORDER BY created_at DESC LIMIT 1;
  IF FOUND THEN
    UPDATE public.whatsapp_crm_outbox SET status='sending',actor_id=actor,updated_at=clock_timestamp() WHERE event_id=c.event_id;
    RETURN jsonb_build_object('event_id',c.event_id,'body',c.body,'reused',true);
  END IF;
  UPDATE public.whatsapp_crm_outbox SET status='abandoned',updated_at=clock_timestamp()
    WHERE conversation_id=h.conversation_id AND status IN ('retryable','sending');
  eid := 'crm-'||gen_random_uuid()::text;
  -- conversation_id is the only free-text value: to_json escapes it.
  payload := format('{"schema_version":1,"protocol_revision":"1.2","event_id":"%s","type":"%s","occurred_at":"%s","data":{"conversation_id":%s,"crm_seller_id":"%s","ownership_version":%s}}',
    eid,p_type,to_char(clock_timestamp() AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS"Z"'),to_json(h.conversation_id)::text,seller,base);
  INSERT INTO public.whatsapp_crm_outbox(event_id,type,opportunity_id,conversation_id,actor_id,crm_seller_id,base_version,body)
    VALUES(eid,p_type,NULL,h.conversation_id,actor,seller,base,payload);
  RETURN jsonb_build_object('event_id',eid,'body',payload,'reused',false);
END $$;

-- Same immutable preparation as whatsapp_message_send_prepare, keyed by conversation.
CREATE FUNCTION public.whatsapp_conversation_message_send_prepare(p_conversation_id text, p_client_message_id uuid, p_text text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE actor uuid := public.current_usuario_id(); h public.whatsapp_handoffs;
  c public.whatsapp_message_send_intents%ROWTYPE; base integer; eid text; occurred timestamptz; payload text;
BEGIN
  IF NOT public.is_active_user() OR actor IS NULL OR NOT public.has_role('user') THEN RAISE EXCEPTION 'forbidden'; END IF;
  PERFORM pg_advisory_xact_lock(174931,1);
  h := public.whatsapp_conversation_handoff(p_conversation_id);
  IF h.external_handoff_id IS NULL THEN RAISE EXCEPTION 'chat_not_linked'; END IF;
  IF NOT (public.current_rol()='admin' OR h.routed_seller_id IS NOT DISTINCT FROM actor) THEN RAISE EXCEPTION 'forbidden'; END IF;
  IF p_client_message_id IS NULL THEN RAISE EXCEPTION 'invalid_client_message_id'; END IF;
  IF p_text IS NULL OR char_length(p_text) NOT BETWEEN 1 AND 4096 THEN RAISE EXCEPTION 'invalid_text'; END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended(p_client_message_id::text,18140000));
  SELECT * INTO c FROM public.whatsapp_message_send_intents WHERE client_message_id=p_client_message_id;
  IF FOUND THEN
    IF c.actor_id<>actor THEN RAISE EXCEPTION 'forbidden'; END IF;
    IF c.conversation_id<>h.conversation_id OR c.text<>p_text THEN RAISE EXCEPTION 'client_message_id_conflict'; END IF;
    RETURN jsonb_build_object('event_id',c.event_id,'body',c.body,'reused',true);
  END IF;
  SELECT version INTO base FROM public.whatsapp_ownership WHERE conversation_id=h.conversation_id;
  base := coalesce(base,0);
  eid := 'crm-'||gen_random_uuid()::text;
  occurred := date_trunc('second',clock_timestamp());
  payload := format('{"schema_version":1,"protocol_revision":"1.2","event_id":"%s","type":"message.send","occurred_at":"%s","data":{"conversation_id":%s,"crm_seller_id":"%s","client_message_id":"%s","ownership_version":%s,"text":%s}}',
    eid,to_char(occurred AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS"Z"'),to_json(h.conversation_id)::text,actor,p_client_message_id,base,to_json(p_text)::text);
  INSERT INTO public.whatsapp_message_send_intents(client_message_id,event_id,opportunity_id,conversation_id,actor_id,crm_seller_id,base_version,text,occurred_at,body)
    VALUES(p_client_message_id,eid,NULL,h.conversation_id,actor,actor,base,p_text,occurred,payload);
  RETURN jsonb_build_object('event_id',eid,'body',payload,'reused',false);
END $$;

-- History of a conversation without an opportunity. Same visibility as whatsapp_opportunity_messages
-- (any active user); acting on the chat stays with the routed seller or an admin.
CREATE FUNCTION public.whatsapp_conversation_messages(p_conversation_id text) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE h public.whatsapp_handoffs;
BEGIN
  IF NOT public.is_active_user() THEN RAISE EXCEPTION 'forbidden'; END IF;
  h := public.whatsapp_conversation_handoff(p_conversation_id);
  IF h.external_handoff_id IS NULL THEN RETURN NULL; END IF;
  RETURN (SELECT coalesce(jsonb_agg(jsonb_build_object(
      'message_id',m.external_message_id,'direction',m.content->>'direction','sender',m.content->>'sender',
      'text',m.content->>'text','sent_at',m.content->>'sent_at','crm_seller_id',m.content->>'crm_seller_id',
      'seller_name',u.nombre)
    ORDER BY (m.content->>'sent_at')::timestamptz, m.created_at, m.external_message_id),'[]'::jsonb)
    FROM public.whatsapp_messages m
    LEFT JOIN public.usuarios u ON u.id::text=m.content->>'crm_seller_id'
    WHERE m.conversation_id=h.conversation_id);
END $$;
REVOKE ALL ON FUNCTION public.whatsapp_conversation_chat_state(text),public.whatsapp_conversation_chat_command(text,text),
  public.whatsapp_conversation_message_send_prepare(text,uuid,text),public.whatsapp_conversation_messages(text) FROM PUBLIC,anon,service_role;
GRANT EXECUTE ON FUNCTION public.whatsapp_conversation_chat_state(text),public.whatsapp_conversation_chat_command(text,text),
  public.whatsapp_conversation_message_send_prepare(text,uuid,text),public.whatsapp_conversation_messages(text) TO authenticated;

-- Conversations page: linked opportunities as before, plus open 1.2 handoffs without a lead link
-- (customer from the handoff, attended by the routed seller). Every row carries conversation_id.
CREATE OR REPLACE FUNCTION public.whatsapp_conversations() RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=public,pg_temp AS $$
BEGIN
  IF NOT public.is_active_user() THEN RAISE EXCEPTION 'forbidden'; END IF;
  RETURN coalesce((SELECT jsonb_agg(row ORDER BY (row->'last_message'->>'sent_at') DESC NULLS LAST, row->>'opportunity_id', row->>'conversation_id') FROM (
    SELECT jsonb_build_object(
      'opportunity_id', o.id,
      'conversation_id', l.conversation_id,
      'code', o.codigo,
      'title', o.titulo,
      'contact_name', c.nombre,
      'phone', coalesce(l.phone, c.telefono),
      'assigned_name', u.nombre,
      'lost', o.perdida_at IS NOT NULL,
      'owner', coalesce(w.owner, 'bot'),
      'holder_name', CASE WHEN w.owner = 'human' THEN h.nombre END,
      'last_message', (SELECT jsonb_build_object('text', left(m.content->>'text', 200), 'sender', m.content->>'sender',
          'direction', m.content->>'direction', 'sent_at', m.content->>'sent_at')
        FROM public.whatsapp_messages m WHERE m.conversation_id = l.conversation_id
        ORDER BY (m.content->>'sent_at')::timestamptz DESC, m.created_at DESC LIMIT 1)
    ) AS row
    FROM public.whatsapp_lead_links l
    JOIN public.oportunidades o ON o.id = l.opportunity_id
    JOIN public.clientes c ON c.id = o.cliente_id
    LEFT JOIN public.usuarios u ON u.id = o.asignado_a
    LEFT JOIN public.whatsapp_ownership w ON w.conversation_id = l.conversation_id
    LEFT JOIN public.usuarios h ON h.id = w.crm_seller_id
    UNION ALL
    SELECT jsonb_build_object(
      'opportunity_id', NULL,
      'conversation_id', ho.conversation_id,
      'code', NULL,
      'title', NULL,
      'contact_name', ho.content->>'name',
      'phone', ho.content->>'phone',
      'assigned_name', u.nombre,
      'lost', false,
      'owner', coalesce(w.owner, 'bot'),
      'holder_name', CASE WHEN w.owner = 'human' THEN h.nombre END,
      'last_message', (SELECT jsonb_build_object('text', left(m.content->>'text', 200), 'sender', m.content->>'sender',
          'direction', m.content->>'direction', 'sent_at', m.content->>'sent_at')
        FROM public.whatsapp_messages m WHERE m.conversation_id = ho.conversation_id
        ORDER BY (m.content->>'sent_at')::timestamptz DESC, m.created_at DESC LIMIT 1)
    )
    FROM public.whatsapp_handoffs ho
    LEFT JOIN public.usuarios u ON u.id = ho.routed_seller_id
    LEFT JOIN public.whatsapp_ownership w ON w.conversation_id = ho.conversation_id
    LEFT JOIN public.usuarios h ON h.id = w.crm_seller_id
    WHERE ho.protocol_revision = '1.2' AND ho.escalates IS NULL AND ho.state <> 'resolved' AND ho.kind IN ('commercial','complaint')
      AND NOT EXISTS (SELECT 1 FROM public.whatsapp_lead_links l WHERE l.conversation_id = ho.conversation_id)
  ) q), '[]'::jsonb);
END $$;
REVOKE ALL ON FUNCTION public.whatsapp_conversations() FROM PUBLIC,anon,service_role;
GRANT EXECUTE ON FUNCTION public.whatsapp_conversations() TO authenticated;

CREATE FUNCTION pg_temp.patch(source text, old_text text, new_text text) RETURNS text LANGUAGE plpgsql AS $$
BEGIN
  IF position(old_text IN source)=0 OR position(old_text IN substring(source FROM position(old_text IN source)+length(old_text)))>0 THEN
    RAISE EXCEPTION 'whatsapp conversation identity prerequisite function drift';
  END IF;
  RETURN replace(source,old_text,new_text);
END $$;

DO $migration$
DECLARE body text;
BEGIN
  -- Seller notifications of a handoff without an opportunity open its conversation.
  -- conversation_id matches ^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$, so it is safe in a query string.
  SELECT pg_get_functiondef('public.whatsapp_complete_handoff(text,uuid)'::regprocedure) INTO body;
  body := pg_temp.patch(body,$old$WHEN h.routed_seller_id IS NOT NULL THEN '/conversaciones' ELSE NULL END);$old$,
    $new$WHEN h.routed_seller_id IS NOT NULL THEN '/conversaciones?conversacion='||h.conversation_id ELSE NULL END);$new$);
  EXECUTE body;
  SELECT pg_get_functiondef('public.whatsapp_receive_handoff_12(text)'::regprocedure) INTO body;
  body := pg_temp.patch(body,$old$ELSE '/conversaciones' END);$old$,
    $new$ELSE '/conversaciones?conversacion='||open_h.conversation_id END);$new$);
  EXECUTE body;
END $migration$;
COMMIT;
