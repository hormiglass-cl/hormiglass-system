-- WhatsApp 1.2d: CRM -> bot handoff.acknowledged / handoff.resolved for the conversation's open
-- 1.2 handoff (never a re-escalation row). Same outbox, bytes, signing, retries and service-only
-- result recording as chat.take. The handoff state moves only after the bot's 200 (applied or
-- duplicate); resolved also resolves the re-escalations hanging off it. The first applied chat.take
-- while the handoff is still notified queues one acknowledgement. Acting: the routed seller (no
-- opportunity) or the opportunity's assigned seller, or an admin. Chat commands ignore handoff rows.
BEGIN;
ALTER TABLE public.whatsapp_crm_outbox DROP CONSTRAINT whatsapp_crm_outbox_type_check;
ALTER TABLE public.whatsapp_crm_outbox
  ADD CONSTRAINT whatsapp_crm_outbox_type_check CHECK (type IN ('chat.take','chat.release','handoff.acknowledged','handoff.resolved')),
  ADD COLUMN handoff_id text REFERENCES public.whatsapp_handoffs(external_handoff_id),
  ADD CONSTRAINT whatsapp_crm_outbox_handoff_check CHECK ((type IN ('handoff.acknowledged','handoff.resolved')) = (handoff_id IS NOT NULL));
CREATE INDEX whatsapp_crm_outbox_handoff_idx ON public.whatsapp_crm_outbox(handoff_id,created_at DESC) WHERE handoff_id IS NOT NULL;
-- At most one live event of each type per handoff (pending, applied or ignored); a superseded or
-- rejected one does not count. «Atender» and the acknowledgement queued by a take cannot both exist.
CREATE UNIQUE INDEX whatsapp_crm_outbox_one_live_handoff_event ON public.whatsapp_crm_outbox(handoff_id,type)
  WHERE handoff_id IS NOT NULL AND status NOT IN ('abandoned','rejected');

-- The open 1.2 contingency handoff of a conversation, linked or not (at most one, see
-- whatsapp_handoffs_one_open_12). whatsapp_conversation_handoff is this, without a lead link.
CREATE FUNCTION public.whatsapp_open_handoff(p_conversation_id text) RETURNS public.whatsapp_handoffs
LANGUAGE sql STABLE SET search_path=public,pg_temp AS $$
  SELECT h.* FROM public.whatsapp_handoffs h
  WHERE h.conversation_id=p_conversation_id AND h.protocol_revision='1.2' AND h.escalates IS NULL AND h.state<>'resolved'
    AND h.kind IN ('commercial','complaint')
$$;
-- What views show of it: null, or {handoff_id, state}.
CREATE FUNCTION public.whatsapp_handoff_summary(p_conversation_id text) RETURNS jsonb
LANGUAGE sql STABLE SET search_path=public,pg_temp AS $$
  SELECT jsonb_build_object('handoff_id',h.external_handoff_id,'state',h.state)
  FROM public.whatsapp_open_handoff(p_conversation_id) h WHERE h.external_handoff_id IS NOT NULL
$$;

-- Writes one handoff event to the outbox; returns null when a live event of that type already exists.
-- Built as text so key order and bytes are fixed; the handoff ID is the only free-text value and
-- to_json escapes it.
CREATE FUNCTION public.whatsapp_handoff_enqueue(h public.whatsapp_handoffs, p_opportunity_id uuid, p_type text, p_actor uuid, p_status text)
RETURNS jsonb LANGUAGE plpgsql SET search_path=public,pg_temp AS $$
DECLARE eid text := 'crm-'||gen_random_uuid()::text; payload text; base integer;
BEGIN
  SELECT version INTO base FROM public.whatsapp_ownership WHERE conversation_id=h.conversation_id;
  payload := format('{"schema_version":1,"protocol_revision":"1.2","event_id":"%s","type":"%s","occurred_at":"%s","data":{"handoff_id":%s,"crm_seller_id":"%s"}}',
    eid,p_type,to_char(clock_timestamp() AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS"Z"'),to_json(h.external_handoff_id)::text,p_actor);
  INSERT INTO public.whatsapp_crm_outbox(event_id,type,opportunity_id,conversation_id,handoff_id,actor_id,crm_seller_id,base_version,body,status)
    VALUES(eid,p_type,p_opportunity_id,h.conversation_id,h.external_handoff_id,p_actor,p_actor,coalesce(base,0),payload,p_status)
    ON CONFLICT (handoff_id,type) WHERE handoff_id IS NOT NULL AND status NOT IN ('abandoned','rejected') DO NOTHING;
  IF NOT FOUND THEN RETURN NULL; END IF;
  RETURN jsonb_build_object('event_id',eid,'body',payload,'reused',false);
END $$;

-- Same retry rules as whatsapp_chat_command, per handoff: a send in flight blocks for 60 seconds,
-- a retry (or the acknowledgement queued by an applied take) resends the same event_id and bytes,
-- anything else supersedes older unsent handoff events. An acknowledgement is sent once per handoff
-- unless the bot rejected it.
CREATE FUNCTION public.whatsapp_handoff_prepare(h public.whatsapp_handoffs, p_opportunity_id uuid, p_type text, p_actor uuid)
RETURNS jsonb LANGUAGE plpgsql SET search_path=public,pg_temp AS $$
DECLARE c public.whatsapp_crm_outbox%ROWTYPE; prepared jsonb;
BEGIN
  IF p_type='handoff.acknowledged' AND h.state<>'notified' THEN RAISE EXCEPTION 'already_acknowledged'; END IF;
  IF EXISTS (SELECT 1 FROM public.whatsapp_crm_outbox WHERE handoff_id=h.external_handoff_id
      AND status='sending' AND updated_at>clock_timestamp()-interval '60 seconds') THEN
    RAISE EXCEPTION 'command_in_progress';
  END IF;
  SELECT * INTO c FROM public.whatsapp_crm_outbox WHERE handoff_id=h.external_handoff_id
    AND status IN ('retryable','sending') AND type=p_type ORDER BY created_at DESC LIMIT 1;
  IF FOUND THEN
    UPDATE public.whatsapp_crm_outbox SET status='sending',actor_id=p_actor,updated_at=clock_timestamp() WHERE event_id=c.event_id;
    RETURN jsonb_build_object('event_id',c.event_id,'body',c.body,'reused',true);
  END IF;
  -- Only an acknowledgement the bot took (applied/duplicate) blocks; a rejected one (409/422) does not.
  IF p_type='handoff.acknowledged' AND EXISTS (SELECT 1 FROM public.whatsapp_crm_outbox
      WHERE handoff_id=h.external_handoff_id AND type='handoff.acknowledged' AND status NOT IN ('abandoned','rejected')) THEN
    RAISE EXCEPTION 'already_acknowledged';
  END IF;
  UPDATE public.whatsapp_crm_outbox SET status='abandoned',updated_at=clock_timestamp()
    WHERE handoff_id=h.external_handoff_id AND status IN ('retryable','sending');
  prepared := public.whatsapp_handoff_enqueue(h,p_opportunity_id,p_type,p_actor,'sending');
  IF prepared IS NULL THEN RAISE EXCEPTION 'command_in_progress'; END IF;
  RETURN prepared;
END $$;

-- Applies the bot's 200 for a handoff event: notified -> acknowledged, open -> resolved (with
-- every re-escalation pointing at it). Never moves a state backwards.
CREATE FUNCTION public.whatsapp_handoff_applied(p_handoff_id text, p_type text) RETURNS void
LANGUAGE plpgsql SET search_path=public,pg_temp AS $$
BEGIN
  UPDATE public.whatsapp_handoffs SET state=CASE WHEN p_type='handoff.resolved' THEN 'resolved' ELSE 'acknowledged' END,
      state_changed_at=clock_timestamp()
    WHERE external_handoff_id=p_handoff_id AND (state='notified' OR (p_type='handoff.resolved' AND state='acknowledged'));
  IF p_type='handoff.resolved' THEN
    UPDATE public.whatsapp_handoffs SET state='resolved',state_changed_at=clock_timestamp()
      WHERE escalates=p_handoff_id AND state<>'resolved';
  END IF;
END $$;

-- After an applied chat.take: queue (not send) the handoff's acknowledgement as the taker while it
-- is still notified. A live acknowledgement («Atender» in flight, already queued or applied) wins
-- through the unique index. The route sends it after its response through whatsapp_*handoff_command.
CREATE FUNCTION public.whatsapp_handoff_auto_acknowledge(p_conversation_id text, p_opportunity_id uuid, p_seller uuid) RETURNS void
LANGUAGE plpgsql SET search_path=public,pg_temp AS $$
DECLARE h public.whatsapp_handoffs;
BEGIN
  h := public.whatsapp_open_handoff(p_conversation_id);
  IF h.state IS DISTINCT FROM 'notified' THEN RETURN; END IF;
  PERFORM public.whatsapp_handoff_enqueue(h,p_opportunity_id,'handoff.acknowledged',p_seller,'retryable');
END $$;
REVOKE ALL ON FUNCTION public.whatsapp_open_handoff(text),public.whatsapp_handoff_summary(text),
  public.whatsapp_handoff_enqueue(public.whatsapp_handoffs,uuid,text,uuid,text),public.whatsapp_handoff_prepare(public.whatsapp_handoffs,uuid,text,uuid),
  public.whatsapp_handoff_applied(text,text),public.whatsapp_handoff_auto_acknowledge(text,uuid,uuid) FROM PUBLIC,anon,authenticated,service_role;
-- whatsapp_chat_command_result runs as service_role and applies results / queues the acknowledgement.
GRANT EXECUTE ON FUNCTION public.whatsapp_open_handoff(text),public.whatsapp_handoff_enqueue(public.whatsapp_handoffs,uuid,text,uuid,text),
  public.whatsapp_handoff_applied(text,text),public.whatsapp_handoff_auto_acknowledge(text,uuid,uuid) TO service_role;

-- «Atender» / «Cerrar contingencia» on an opportunity's chat: its assigned seller or an admin.
CREATE FUNCTION public.whatsapp_handoff_command(p_opportunity_id uuid, p_type text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE l public.whatsapp_lead_links%ROWTYPE; h public.whatsapp_handoffs; actor uuid := public.current_usuario_id(); assigned uuid;
BEGIN
  IF NOT public.is_active_user() OR actor IS NULL OR NOT public.has_role('user') THEN RAISE EXCEPTION 'forbidden'; END IF;
  IF p_type IS NULL OR p_type NOT IN ('handoff.acknowledged','handoff.resolved') THEN RAISE EXCEPTION 'invalid_command'; END IF;
  PERFORM pg_advisory_xact_lock(174931,1);
  SELECT * INTO l FROM public.whatsapp_lead_links WHERE opportunity_id=p_opportunity_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'chat_not_linked'; END IF;
  SELECT asignado_a INTO assigned FROM public.oportunidades WHERE id=l.opportunity_id;
  IF NOT (public.current_rol()='admin' OR assigned IS NOT DISTINCT FROM actor) THEN RAISE EXCEPTION 'forbidden'; END IF;
  h := public.whatsapp_open_handoff(l.conversation_id);
  IF h.external_handoff_id IS NULL THEN RAISE EXCEPTION 'no_open_handoff'; END IF;
  RETURN public.whatsapp_handoff_prepare(h,l.opportunity_id,p_type,actor);
END $$;

-- The same for a handed-off conversation without an opportunity: its routed seller or an admin.
CREATE FUNCTION public.whatsapp_conversation_handoff_command(p_conversation_id text, p_type text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE h public.whatsapp_handoffs; actor uuid := public.current_usuario_id();
BEGIN
  IF NOT public.is_active_user() OR actor IS NULL OR NOT public.has_role('user') THEN RAISE EXCEPTION 'forbidden'; END IF;
  IF p_type IS NULL OR p_type NOT IN ('handoff.acknowledged','handoff.resolved') THEN RAISE EXCEPTION 'invalid_command'; END IF;
  PERFORM pg_advisory_xact_lock(174931,1);
  h := public.whatsapp_conversation_handoff(p_conversation_id);
  IF h.external_handoff_id IS NULL THEN RAISE EXCEPTION 'no_open_handoff'; END IF;
  IF NOT (public.current_rol()='admin' OR h.routed_seller_id IS NOT DISTINCT FROM actor) THEN RAISE EXCEPTION 'forbidden'; END IF;
  RETURN public.whatsapp_handoff_prepare(h,NULL,p_type,actor);
END $$;
REVOKE ALL ON FUNCTION public.whatsapp_handoff_command(uuid,text),public.whatsapp_conversation_handoff_command(text,text) FROM PUBLIC,anon,service_role;
GRANT EXECUTE ON FUNCTION public.whatsapp_handoff_command(uuid,text),public.whatsapp_conversation_handoff_command(text,text) TO authenticated;

CREATE FUNCTION pg_temp.patch(source text, old_text text, new_text text) RETURNS text LANGUAGE plpgsql AS $$
BEGIN
  IF position(old_text IN source)=0 OR position(old_text IN substring(source FROM position(old_text IN source)+length(old_text)))>0 THEN
    RAISE EXCEPTION 'whatsapp handoff closure prerequisite function drift';
  END IF;
  RETURN replace(source,old_text,new_text);
END $$;

DO $migration$
DECLARE body text;
BEGIN
  -- Result recording: handoff events answer {event_id, result: applied | duplicate}; 503 and
  -- network errors stay retryable and anything else is a stop, exactly like chat commands.
  SELECT pg_get_functiondef('public.whatsapp_chat_command_result(text,integer,jsonb,integer)'::regprocedure) INTO body;
  body := pg_temp.patch(body,$old$  IF p_http_status=200 THEN
    IF jsonb_typeof(kept->'ownership_version')$old$,
    $new$  IF p_http_status=200 AND c.handoff_id IS NOT NULL THEN
    IF kept->>'result' IN ('applied','duplicate') THEN new_status := 'applied';
    ELSE new_status := 'rejected'; code := 'invalid_response'; END IF;
  ELSIF p_http_status=200 THEN
    IF jsonb_typeof(kept->'ownership_version')$new$);
  body := pg_temp.patch(body,$old$  IF new_status='applied' THEN
    SELECT * INTO st FROM public.whatsapp_ownership$old$,
    $new$  IF new_status='applied' AND c.handoff_id IS NULL THEN
    SELECT * INTO st FROM public.whatsapp_ownership$new$);
  body := pg_temp.patch(body,$old$  UPDATE public.whatsapp_crm_outbox SET status=new_status,$old$,
    $new$  IF new_status='applied' AND c.handoff_id IS NOT NULL THEN
    PERFORM public.whatsapp_handoff_applied(c.handoff_id,c.type);
  ELSIF new_status='applied' AND c.type='chat.take' THEN
    PERFORM public.whatsapp_handoff_auto_acknowledge(c.conversation_id,c.opportunity_id,c.crm_seller_id);
  END IF;
  UPDATE public.whatsapp_crm_outbox SET status=new_status,$new$);
  EXECUTE body;

  -- Chat commands and their last_command see chat rows only; handoff events never block,
  -- supersede or show up as a chat command. Both states expose the open handoff.
  SELECT pg_get_functiondef('public.whatsapp_chat_command(uuid,text)'::regprocedure) INTO body;
  body := pg_temp.patch(body,$old$AND status='sending' AND updated_at>$old$,$new$AND status='sending' AND handoff_id IS NULL AND updated_at>$new$);
  body := pg_temp.patch(body,$old$AND status IN ('retryable','sending');$old$,$new$AND handoff_id IS NULL AND status IN ('retryable','sending');$new$);
  EXECUTE body;
  SELECT pg_get_functiondef('public.whatsapp_conversation_chat_command(text,text)'::regprocedure) INTO body;
  body := pg_temp.patch(body,$old$AND status='sending' AND updated_at>$old$,$new$AND status='sending' AND handoff_id IS NULL AND updated_at>$new$);
  body := pg_temp.patch(body,$old$AND status IN ('retryable','sending');$old$,$new$AND handoff_id IS NULL AND status IN ('retryable','sending');$new$);
  EXECUTE body;
  SELECT pg_get_functiondef('public.whatsapp_chat_state(uuid)'::regprocedure) INTO body;
  body := pg_temp.patch(body,$old$WHERE conversation_id=l.conversation_id ORDER BY created_at DESC LIMIT 1;$old$,
    $new$WHERE conversation_id=l.conversation_id AND handoff_id IS NULL ORDER BY created_at DESC LIMIT 1;$new$);
  body := pg_temp.patch(body,$old$    'last_command',last_command);$old$,
    $new$    'last_command',last_command,
    'handoff',public.whatsapp_handoff_summary(l.conversation_id),
    'can_manage_handoff',public.has_role('user') AND (is_admin OR assigned IS NOT DISTINCT FROM actor)
      AND public.whatsapp_handoff_summary(l.conversation_id) IS NOT NULL);$new$);
  EXECUTE body;
  SELECT pg_get_functiondef('public.whatsapp_conversation_chat_state(text)'::regprocedure) INTO body;
  body := pg_temp.patch(body,$old$WHERE conversation_id=h.conversation_id ORDER BY created_at DESC LIMIT 1;$old$,
    $new$WHERE conversation_id=h.conversation_id AND handoff_id IS NULL ORDER BY created_at DESC LIMIT 1;$new$);
  body := pg_temp.patch(body,$old$    'last_command',last_command);$old$,
    $new$    'last_command',last_command,
    'handoff',jsonb_build_object('handoff_id',h.external_handoff_id,'state',h.state),
    'can_manage_handoff',public.has_role('user') AND (is_admin OR h.routed_seller_id IS NOT DISTINCT FROM actor));$new$);
  EXECUTE body;

  -- Conversations page: every row also carries its open handoff (null or {handoff_id, state}).
  SELECT pg_get_functiondef('public.whatsapp_conversations()'::regprocedure) INTO body;
  body := pg_temp.patch(body,$old$FROM public.whatsapp_messages m WHERE m.conversation_id = l.conversation_id
        ORDER BY (m.content->>'sent_at')::timestamptz DESC, m.created_at DESC LIMIT 1)
    ) AS row$old$,
    $new$FROM public.whatsapp_messages m WHERE m.conversation_id = l.conversation_id
        ORDER BY (m.content->>'sent_at')::timestamptz DESC, m.created_at DESC LIMIT 1),
      'handoff', public.whatsapp_handoff_summary(l.conversation_id)
    ) AS row$new$);
  body := pg_temp.patch(body,$old$FROM public.whatsapp_messages m WHERE m.conversation_id = ho.conversation_id
        ORDER BY (m.content->>'sent_at')::timestamptz DESC, m.created_at DESC LIMIT 1)
    )$old$,
    $new$FROM public.whatsapp_messages m WHERE m.conversation_id = ho.conversation_id
        ORDER BY (m.content->>'sent_at')::timestamptz DESC, m.created_at DESC LIMIT 1),
      'handoff', jsonb_build_object('handoff_id', ho.external_handoff_id, 'state', ho.state)
    )$new$);
  EXECUTE body;
END $migration$;
COMMIT;
