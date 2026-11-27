-- WhatsApp 1.3 outbound chat actions. A known contact supersedes the supplied episode/lead key.
BEGIN;
ALTER TABLE public.whatsapp_crm_outbox
  ALTER COLUMN conversation_id DROP NOT NULL,
  ADD COLUMN contact_id text REFERENCES public.whatsapp_contacts(contact_id),
  ADD COLUMN auto_ack_handoff_id text REFERENCES public.whatsapp_handoffs(external_handoff_id),
  ADD COLUMN auto_ack_opportunity_id uuid REFERENCES public.oportunidades(id),
  ADD CONSTRAINT whatsapp_crm_outbox_auto_ack_target CHECK (
    (auto_ack_handoff_id IS NULL AND auto_ack_opportunity_id IS NULL) OR
    (auto_ack_handoff_id IS NOT NULL AND contact_id IS NOT NULL AND type='chat.take')),
  ADD CONSTRAINT whatsapp_crm_outbox_contact_target CHECK (
    (contact_id IS NULL AND conversation_id IS NOT NULL) OR
    (contact_id IS NOT NULL AND conversation_id IS NULL AND opportunity_id IS NULL AND handoff_id IS NULL));
CREATE INDEX whatsapp_crm_outbox_contact_idx ON public.whatsapp_crm_outbox(contact_id,created_at DESC) WHERE contact_id IS NOT NULL;
ALTER TABLE public.whatsapp_message_send_intents
  ALTER COLUMN conversation_id DROP NOT NULL,
  ADD COLUMN contact_id text REFERENCES public.whatsapp_contacts(contact_id),
  ADD CONSTRAINT whatsapp_message_send_contact_target CHECK (
    (contact_id IS NULL AND conversation_id IS NOT NULL) OR
    (contact_id IS NOT NULL AND conversation_id IS NULL AND opportunity_id IS NULL));

-- No authoritative holder can be inferred by comparing two legacy episode versions. Only use
-- them as a floor; the bot remains authoritative until it confirms or echoes contact ownership.
CREATE FUNCTION public.whatsapp_contact_command_base(p_contact_id text) RETURNS integer
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
  SELECT greatest(coalesce((SELECT version FROM public.whatsapp_contact_ownership WHERE contact_id=p_contact_id),0),
    coalesce((SELECT max(o.version) FROM public.whatsapp_contact_conversations x
      JOIN public.whatsapp_ownership o USING (conversation_id) WHERE x.contact_id=p_contact_id),0))
$$;

-- A recorded alias is not permission to manage any handoff. Recheck the same episode, current
-- assignee/routed seller (or admin), and the notified handoff at confirmation and dispatch.
CREATE FUNCTION public.whatsapp_contact_ack_target(p_handoff_id text, p_opportunity_id uuid, p_actor uuid)
RETURNS public.whatsapp_handoffs LANGUAGE plpgsql STABLE SET search_path=pg_catalog,pg_temp AS $$
DECLARE h public.whatsapp_handoffs; actor_role text; assigned uuid;
BEGIN
  IF p_handoff_id IS NULL THEN RETURN NULL; END IF;
  SELECT rol INTO actor_role FROM public.usuarios WHERE id=p_actor AND activo;
  IF actor_role IS NULL OR actor_role NOT IN ('user','admin') THEN RETURN NULL; END IF;
  SELECT * INTO h FROM public.whatsapp_handoffs WHERE external_handoff_id=p_handoff_id;
  IF h.state IS DISTINCT FROM 'notified' OR h.external_handoff_id IS DISTINCT FROM
    (public.whatsapp_open_handoff(h.conversation_id)).external_handoff_id THEN RETURN NULL; END IF;
  IF p_opportunity_id IS NOT NULL THEN
    SELECT o.asignado_a INTO assigned FROM public.whatsapp_lead_links l JOIN public.oportunidades o ON o.id=l.opportunity_id
      WHERE l.opportunity_id=p_opportunity_id AND l.conversation_id=h.conversation_id;
    IF NOT FOUND THEN RETURN NULL; END IF;
  ELSE
    IF EXISTS (SELECT 1 FROM public.whatsapp_lead_links WHERE conversation_id=h.conversation_id) THEN RETURN NULL; END IF;
    assigned := h.routed_seller_id;
  END IF;
  IF actor_role<>'admin' AND assigned IS DISTINCT FROM p_actor THEN RETURN NULL; END IF;
  RETURN h;
END $$;

-- The existing 'user' role is ventas, and has_role includes active admins. Use usuarios.id,
-- as for legacy commands; clients never supply seller identity or admin status.
CREATE FUNCTION public.whatsapp_contact_chat_prepare(p_contact_id text, p_type text, p_episode text, p_opportunity_id uuid) RETURNS jsonb
LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
DECLARE st public.whatsapp_contact_ownership%ROWTYPE; c public.whatsapp_crm_outbox%ROWTYPE; h public.whatsapp_handoffs;
  actor uuid := public.current_usuario_id(); seller uuid; base integer; eid text; payload text;
BEGIN
  IF NOT public.is_active_user() OR actor IS NULL OR NOT public.has_role('user') THEN RAISE EXCEPTION 'forbidden'; END IF;
  IF p_type IS NULL OR p_type NOT IN ('chat.take','chat.release') THEN RAISE EXCEPTION 'invalid_command'; END IF;
  -- Same lock as result recording, ingress identity mapping and the legacy entry points below.
  PERFORM pg_advisory_xact_lock(174931,1);
  PERFORM 1 FROM public.whatsapp_contacts WHERE contact_id=p_contact_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'chat_not_linked'; END IF;
  SELECT * INTO st FROM public.whatsapp_contact_ownership WHERE contact_id=p_contact_id;
  seller := actor;
  IF p_type='chat.take' AND st.owner='human' THEN
    IF st.crm_seller_id IS NOT DISTINCT FROM actor THEN RAISE EXCEPTION 'already_holder'; END IF;
    RAISE EXCEPTION 'ownership_conflict';
  ELSIF p_type='chat.release' THEN
    IF st.owner IS DISTINCT FROM 'human' OR st.crm_seller_id IS NULL THEN RAISE EXCEPTION 'chat_not_taken'; END IF;
    IF st.crm_seller_id<>actor AND public.current_rol()<>'admin' THEN RAISE EXCEPTION 'ownership_conflict'; END IF;
    seller := st.crm_seller_id;
  END IF;
  base := public.whatsapp_contact_command_base(p_contact_id);
  -- An already dispatched legacy command can finish during the transition; don't resend its bytes
  -- under the new key. A contact command never selects or supersedes a handoff event.
  IF EXISTS (SELECT 1 FROM public.whatsapp_crm_outbox o WHERE o.handoff_id IS NULL
      AND (o.contact_id=p_contact_id OR EXISTS (SELECT 1 FROM public.whatsapp_contact_conversations x
        WHERE x.contact_id=p_contact_id AND x.conversation_id=o.conversation_id))
      AND o.status='sending' AND o.updated_at>clock_timestamp()-interval '60 seconds') THEN
    RAISE EXCEPTION 'command_in_progress';
  END IF;
  SELECT * INTO c FROM public.whatsapp_crm_outbox WHERE contact_id=p_contact_id
    AND status IN ('retryable','sending') AND type=p_type AND crm_seller_id=seller AND base_version=base
    ORDER BY created_at DESC LIMIT 1;
  IF FOUND THEN
    UPDATE public.whatsapp_crm_outbox SET status='sending',actor_id=actor,updated_at=clock_timestamp() WHERE event_id=c.event_id;
    RETURN jsonb_build_object('event_id',c.event_id,'body',c.body,'reused',true,'contact_keyed',true,
      'auto_ack',c.auto_ack_handoff_id IS NOT NULL);
  END IF;
  UPDATE public.whatsapp_crm_outbox SET status='abandoned',updated_at=clock_timestamp()
    WHERE contact_id=p_contact_id AND status IN ('retryable','sending');
  eid := 'crm-'||gen_random_uuid()::text;
  payload := format('{"schema_version":1,"protocol_revision":"1.3","event_id":"%s","type":"%s","occurred_at":"%s","data":{"contact_id":%s,"crm_seller_id":"%s","ownership_version":%s}}',
    eid,p_type,to_char(clock_timestamp() AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS"Z"'),to_json(p_contact_id)::text,seller,base);
  IF p_type='chat.take' AND p_episode IS NOT NULL THEN
    h := public.whatsapp_open_handoff(p_episode);
    h := public.whatsapp_contact_ack_target(h.external_handoff_id,p_opportunity_id,actor);
  END IF;
  INSERT INTO public.whatsapp_crm_outbox(event_id,type,contact_id,actor_id,crm_seller_id,base_version,body,auto_ack_handoff_id,auto_ack_opportunity_id)
    VALUES(eid,p_type,p_contact_id,actor,seller,base,payload,h.external_handoff_id,
      CASE WHEN h.external_handoff_id IS NOT NULL THEN p_opportunity_id END);
  RETURN jsonb_build_object('event_id',eid,'body',payload,'reused',false,'contact_keyed',true,'auto_ack',h.external_handoff_id IS NOT NULL);
END $$;

CREATE FUNCTION public.whatsapp_contact_chat_command(p_contact_id text, p_type text) RETURNS jsonb
LANGUAGE sql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
  SELECT public.whatsapp_contact_chat_prepare(p_contact_id,p_type,NULL,NULL)
$$;

-- Dispatch the acknowledgement queued for this exact take, not for the retry's input alias.
CREATE FUNCTION public.whatsapp_contact_take_acknowledgement(p_take_event_id text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE c public.whatsapp_crm_outbox%ROWTYPE; h public.whatsapp_handoffs; actor uuid := public.current_usuario_id();
BEGIN
  IF NOT public.is_active_user() OR actor IS NULL OR NOT public.has_role('user') THEN RAISE EXCEPTION 'forbidden'; END IF;
  PERFORM pg_advisory_xact_lock(174931,1);
  SELECT * INTO c FROM public.whatsapp_crm_outbox WHERE event_id=p_take_event_id AND actor_id=actor;
  IF NOT FOUND THEN RAISE EXCEPTION 'forbidden'; END IF;
  IF c.status='applied' AND c.auto_ack_handoff_id IS NOT NULL THEN
    h := public.whatsapp_contact_ack_target(c.auto_ack_handoff_id,c.auto_ack_opportunity_id,actor);
  END IF;
  IF h.external_handoff_id IS NULL OR NOT EXISTS (SELECT 1 FROM public.whatsapp_crm_outbox
    WHERE handoff_id=h.external_handoff_id AND type='handoff.acknowledged' AND crm_seller_id=actor
      AND status IN ('retryable','sending')) THEN RAISE EXCEPTION 'no_open_handoff'; END IF;
  RETURN public.whatsapp_handoff_prepare(h,c.auto_ack_opportunity_id,'handoff.acknowledged',actor);
END $$;

CREATE FUNCTION public.whatsapp_contact_message_send_prepare(p_contact_id text, p_client_message_id uuid, p_text text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE actor uuid := public.current_usuario_id(); c public.whatsapp_message_send_intents%ROWTYPE;
  base integer; eid text; occurred timestamptz; payload text;
BEGIN
  IF NOT public.is_active_user() OR actor IS NULL OR NOT public.has_role('user') THEN RAISE EXCEPTION 'forbidden'; END IF;
  PERFORM pg_advisory_xact_lock(174931,1);
  PERFORM 1 FROM public.whatsapp_contacts WHERE contact_id=p_contact_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'chat_not_linked'; END IF;
  IF p_client_message_id IS NULL THEN RAISE EXCEPTION 'invalid_client_message_id'; END IF;
  IF p_text IS NULL OR char_length(p_text) NOT BETWEEN 1 AND 4096 THEN RAISE EXCEPTION 'invalid_text'; END IF;
  IF EXISTS (SELECT 1 FROM public.whatsapp_contact_ownership WHERE contact_id=p_contact_id
    AND owner='human' AND crm_seller_id IS DISTINCT FROM actor) THEN RAISE EXCEPTION 'ownership_conflict'; END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended(p_client_message_id::text,18140000));
  SELECT * INTO c FROM public.whatsapp_message_send_intents WHERE client_message_id=p_client_message_id;
  IF FOUND THEN
    IF c.actor_id<>actor THEN RAISE EXCEPTION 'forbidden'; END IF;
    IF c.contact_id IS DISTINCT FROM p_contact_id OR c.text<>p_text THEN RAISE EXCEPTION 'client_message_id_conflict'; END IF;
    RETURN jsonb_build_object('event_id',c.event_id,'body',c.body,'reused',true);
  END IF;
  base := public.whatsapp_contact_command_base(p_contact_id);
  eid := 'crm-'||gen_random_uuid()::text;
  occurred := date_trunc('second',clock_timestamp());
  payload := format('{"schema_version":1,"protocol_revision":"1.3","event_id":"%s","type":"message.send","occurred_at":"%s","data":{"contact_id":%s,"crm_seller_id":"%s","client_message_id":"%s","ownership_version":%s,"text":%s}}',
    eid,to_char(occurred AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS"Z"'),to_json(p_contact_id)::text,actor,p_client_message_id,base,to_json(p_text)::text);
  INSERT INTO public.whatsapp_message_send_intents(client_message_id,event_id,contact_id,actor_id,crm_seller_id,base_version,text,occurred_at,body)
    VALUES(p_client_message_id,eid,p_contact_id,actor,actor,base,p_text,occurred,payload);
  RETURN jsonb_build_object('event_id',eid,'body',payload,'reused',false);
END $$;

-- Keep existing panels consistent after a contact command even if the reply arrives before the
-- webhook echo. Handoff summaries and their permissions still belong to the specific episode.
CREATE FUNCTION public.whatsapp_contact_chat_state(p_contact_id text, p_handoff jsonb, p_can_manage boolean)
RETURNS jsonb LANGUAGE plpgsql STABLE SET search_path=pg_catalog,pg_temp AS $$
DECLARE st public.whatsapp_contact_ownership%ROWTYPE; c public.whatsapp_crm_outbox%ROWTYPE;
  actor uuid := public.current_usuario_id(); holder uuid; last_command jsonb;
BEGIN
  SELECT * INTO st FROM public.whatsapp_contact_ownership WHERE contact_id=p_contact_id;
  SELECT * INTO c FROM public.whatsapp_crm_outbox WHERE contact_id=p_contact_id ORDER BY created_at DESC LIMIT 1;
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
    'can_take',public.has_role('user') AND st.owner IS DISTINCT FROM 'human',
    'can_release',public.has_role('user') AND st.owner='human' AND st.crm_seller_id IS NOT NULL
      AND (public.current_rol()='admin' OR st.crm_seller_id=actor),
    'last_command',last_command,'handoff',p_handoff,'can_manage_handoff',p_can_manage);
END $$;

REVOKE ALL ON FUNCTION public.whatsapp_contact_chat_state(text,jsonb,boolean),public.whatsapp_contact_command_base(text),public.whatsapp_contact_chat_command(text,text),
  public.whatsapp_contact_message_send_prepare(text,uuid,text),public.whatsapp_contact_ack_target(text,uuid,uuid),
  public.whatsapp_contact_chat_prepare(text,text,text,uuid),public.whatsapp_contact_take_acknowledgement(text) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.whatsapp_contact_chat_command(text,text),public.whatsapp_contact_message_send_prepare(text,uuid,text),
  public.whatsapp_contact_take_acknowledgement(text) TO authenticated;
GRANT EXECUTE ON FUNCTION public.whatsapp_contact_ack_target(text,uuid,uuid) TO service_role;

-- Amend the existing RPCs in place: retain their grants, legacy behavior and exact payload bytes.
CREATE OR REPLACE FUNCTION pg_temp.patch(source text, old_text text, new_text text) RETURNS text LANGUAGE plpgsql AS $$
BEGIN
  IF position(old_text IN source)=0 OR position(old_text IN substring(source FROM position(old_text IN source)+length(old_text)))>0 THEN
    RAISE EXCEPTION 'whatsapp contact commands prerequisite function drift: %',old_text;
  END IF;
  RETURN replace(source,old_text,new_text);
END $$;
DO $migration$
DECLARE body text; fn regprocedure; key_lookup text;
BEGIN
  FOREACH fn IN ARRAY ARRAY['public.whatsapp_chat_command(uuid,text)'::regprocedure,
    'public.whatsapp_message_send_prepare(uuid,uuid,text)'::regprocedure,
    'public.whatsapp_conversation_chat_command(text,text)'::regprocedure,
    'public.whatsapp_conversation_message_send_prepare(text,uuid,text)'::regprocedure] LOOP
    SELECT pg_get_functiondef(fn) INTO body;
    body := pg_temp.patch(body,'DECLARE','DECLARE cid text;');
    IF fn IN ('public.whatsapp_chat_command(uuid,text)'::regprocedure,'public.whatsapp_message_send_prepare(uuid,uuid,text)'::regprocedure) THEN
      body := pg_temp.patch(body,'  SELECT * INTO l FROM public.whatsapp_lead_links',
        '  PERFORM pg_advisory_xact_lock(174931,1);' || chr(10) || '  SELECT * INTO l FROM public.whatsapp_lead_links');
      key_lookup := 'l.conversation_id';
    ELSE
      key_lookup := 'p_conversation_id';
    END IF;
    IF fn IN ('public.whatsapp_chat_command(uuid,text)'::regprocedure,'public.whatsapp_conversation_chat_command(text,text)'::regprocedure) THEN
      IF key_lookup='l.conversation_id' THEN
        body := pg_temp.patch(body,$old$  SELECT * INTO st FROM public.whatsapp_ownership$old$,
          format('  SELECT contact_id INTO cid FROM public.whatsapp_contact_conversations WHERE conversation_id=%s;'
            || E'\n  IF FOUND THEN RETURN public.whatsapp_contact_chat_prepare(cid,p_type,l.conversation_id,l.opportunity_id); END IF;\n',key_lookup) || '  SELECT * INTO st FROM public.whatsapp_ownership');
      ELSE
        body := pg_temp.patch(body,$old$  h := public.whatsapp_conversation_handoff$old$,
          $new$  SELECT contact_id INTO cid FROM public.whatsapp_contact_conversations WHERE conversation_id=p_conversation_id;
  IF FOUND THEN RETURN public.whatsapp_contact_chat_prepare(cid,p_type,p_conversation_id,NULL); END IF;
  h := public.whatsapp_conversation_handoff$new$);
      END IF;
    ELSE
      IF key_lookup='l.conversation_id' THEN
        body := pg_temp.patch(body,$old$  IF NOT (public.current_rol()='admin' OR assigned$old$,
          $new$  SELECT contact_id INTO cid FROM public.whatsapp_contact_conversations WHERE conversation_id=l.conversation_id;
  IF FOUND THEN RETURN public.whatsapp_contact_message_send_prepare(cid,p_client_message_id,p_text); END IF;
  IF NOT (public.current_rol()='admin' OR assigned$new$);
        body := pg_temp.patch(body,'IF c.opportunity_id<>','IF c.contact_id IS NOT NULL OR c.opportunity_id<>');
      ELSE
        body := pg_temp.patch(body,$old$  h := public.whatsapp_conversation_handoff$old$,
          $new$  SELECT contact_id INTO cid FROM public.whatsapp_contact_conversations WHERE conversation_id=p_conversation_id;
  IF FOUND THEN RETURN public.whatsapp_contact_message_send_prepare(cid,p_client_message_id,p_text); END IF;
  h := public.whatsapp_conversation_handoff$new$);
        body := pg_temp.patch(body,'IF c.conversation_id<>','IF c.contact_id IS NOT NULL OR c.conversation_id<>');
      END IF;
    END IF;
    EXECUTE body;
  END LOOP;

  SELECT pg_get_functiondef('public.whatsapp_chat_state(uuid)'::regprocedure) INTO body;
  body := pg_temp.patch(body,'DECLARE','DECLARE cid text; handoff jsonb;');
  body := pg_temp.patch(body,$old$  SELECT * INTO st FROM public.whatsapp_ownership$old$,$new$  SELECT contact_id INTO cid FROM public.whatsapp_contact_conversations WHERE conversation_id=l.conversation_id;
  IF FOUND THEN
    handoff := public.whatsapp_handoff_summary(l.conversation_id);
    RETURN public.whatsapp_contact_chat_state(cid,handoff,
      public.has_role('user') AND (is_admin OR assigned IS NOT DISTINCT FROM actor) AND handoff IS NOT NULL);
  END IF;
  SELECT * INTO st FROM public.whatsapp_ownership$new$);
  EXECUTE body;
  SELECT pg_get_functiondef('public.whatsapp_conversation_chat_state(text)'::regprocedure) INTO body;
  body := pg_temp.patch(body,'DECLARE','DECLARE cid text;');
  body := pg_temp.patch(body,$old$  IF h.external_handoff_id IS NULL THEN RETURN NULL; END IF;$old$,$new$  SELECT contact_id INTO cid FROM public.whatsapp_contact_conversations WHERE conversation_id=p_conversation_id;
  IF FOUND THEN
    RETURN public.whatsapp_contact_chat_state(cid,
      CASE WHEN h.external_handoff_id IS NOT NULL THEN jsonb_build_object('handoff_id',h.external_handoff_id,'state',h.state) END,
      public.has_role('user') AND (is_admin OR h.routed_seller_id IS NOT DISTINCT FROM actor) AND h.external_handoff_id IS NOT NULL);
  END IF;
  IF h.external_handoff_id IS NULL THEN RETURN NULL; END IF;$new$);
  EXECUTE body;

  -- Same rows, keys, filters and sort as before. A canonical contact owner supersedes the episode
  -- projection; if not yet received/confirmed, preserve that episode's legacy owner and holder.
  SELECT pg_get_functiondef('public.whatsapp_conversations()'::regprocedure) INTO body;
  FOREACH key_lookup IN ARRAY ARRAY['l.conversation_id','ho.conversation_id'] LOOP
    body := pg_temp.patch(body,'LEFT JOIN public.whatsapp_ownership w ON w.conversation_id = ' || key_lookup,
      format($join$LEFT JOIN public.whatsapp_ownership legacy ON legacy.conversation_id = %1$s
    LEFT JOIN public.whatsapp_contact_conversations mapped ON mapped.conversation_id = %1$s
    LEFT JOIN public.whatsapp_contact_ownership canonical ON canonical.contact_id = mapped.contact_id
    LEFT JOIN LATERAL (SELECT coalesce(canonical.owner,legacy.owner) AS owner,
      CASE WHEN canonical.contact_id IS NOT NULL THEN canonical.crm_seller_id ELSE legacy.crm_seller_id END AS crm_seller_id) w ON true$join$,key_lookup));
  END LOOP;
  EXECUTE body;

  -- Share the result RPC's validation, response filtering, retry classification and outbox write.
  SELECT pg_get_functiondef('public.whatsapp_chat_command_result(text,integer,jsonb,integer)'::regprocedure) INTO body;
  body := pg_temp.patch(body,'  kept jsonb;',
    '  contact_state public.whatsapp_contact_ownership%ROWTYPE; ack_handoff public.whatsapp_handoffs; kept jsonb;');
  body := pg_temp.patch(body,$old$  IF new_status='applied' AND c.handoff_id IS NULL THEN$old$,
    $new$  IF new_status='applied' AND c.contact_id IS NOT NULL THEN
    SELECT * INTO contact_state FROM public.whatsapp_contact_ownership WHERE contact_id=c.contact_id;
    IF v<=c.base_version THEN
      new_status := 'rejected'; code := 'invalid_response';
    ELSIF contact_state.version>v THEN
      new_status := 'ignored_stale';
    ELSIF contact_state.version=v AND (contact_state.owner IS DISTINCT FROM CASE WHEN c.type='chat.take' THEN 'human' ELSE 'bot' END
      OR contact_state.crm_seller_id IS DISTINCT FROM CASE WHEN c.type='chat.take' THEN c.crm_seller_id END
      OR contact_state.source IS DISTINCT FROM CASE WHEN c.type='chat.take' THEN 'crm' END
      OR contact_state.release_reason IS DISTINCT FROM CASE WHEN c.type='chat.release' THEN 'seller_released' END) THEN
      new_status := 'rejected'; code := 'ownership_conflict';
    ELSE
      INSERT INTO public.whatsapp_contact_ownership(contact_id,version,owner,crm_seller_id,source,release_reason)
        VALUES(c.contact_id,v,CASE WHEN c.type='chat.take' THEN 'human' ELSE 'bot' END,
          CASE WHEN c.type='chat.take' THEN c.crm_seller_id END,
          CASE WHEN c.type='chat.take' THEN 'crm' END,
          CASE WHEN c.type='chat.release' THEN 'seller_released' END)
        ON CONFLICT(contact_id) DO UPDATE SET version=excluded.version,owner=excluded.owner,crm_seller_id=excluded.crm_seller_id,
          source=excluded.source,release_reason=excluded.release_reason,updated_at=now()
        WHERE whatsapp_contact_ownership.version<excluded.version;
    END IF;
  ELSIF new_status='applied' AND c.handoff_id IS NULL THEN$new$);
  body := pg_temp.patch(body,$old$  ELSIF new_status='applied' AND c.type='chat.take' THEN$old$,
    $new$  ELSIF new_status='applied' AND c.type='chat.take' AND c.auto_ack_handoff_id IS NOT NULL THEN
    ack_handoff := public.whatsapp_contact_ack_target(c.auto_ack_handoff_id,c.auto_ack_opportunity_id,c.actor_id);
    IF ack_handoff.external_handoff_id IS NOT NULL THEN
      PERFORM public.whatsapp_handoff_enqueue(ack_handoff,c.auto_ack_opportunity_id,'handoff.acknowledged',c.actor_id,'retryable');
    END IF;
  ELSIF new_status='applied' AND c.type='chat.take' AND c.contact_id IS NULL THEN$new$);
  body := pg_temp.patch(body,$old$  SELECT * INTO st FROM public.whatsapp_ownership WHERE conversation_id=c.conversation_id;
  IF kept$old$,$new$  IF c.contact_id IS NOT NULL THEN
    SELECT version,owner INTO st.version,st.owner FROM public.whatsapp_contact_ownership WHERE contact_id=c.contact_id;
  ELSE
    SELECT * INTO st FROM public.whatsapp_ownership WHERE conversation_id=c.conversation_id;
  END IF;
  IF kept$new$);
  EXECUTE body;
END $migration$;
COMMIT;
