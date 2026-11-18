-- T2a: private, immutable message.send preparation only. No transport/result API,
-- chat.take side effect, ownership transition or synthetic message history.
BEGIN;
CREATE TABLE public.whatsapp_message_send_intents (
  client_message_id uuid PRIMARY KEY,
  event_id text NOT NULL UNIQUE CHECK (event_id ~ '^crm-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'),
  opportunity_id uuid NOT NULL REFERENCES public.oportunidades(id),
  conversation_id text NOT NULL,
  actor_id uuid NOT NULL REFERENCES public.usuarios(id),
  crm_seller_id uuid NOT NULL REFERENCES public.usuarios(id) CHECK (crm_seller_id=actor_id),
  base_version integer NOT NULL CHECK (base_version>=0),
  text text NOT NULL CHECK (char_length(text) BETWEEN 1 AND 4096),
  occurred_at timestamptz NOT NULL,
  -- Serialized once, not reconstructed from jsonb on replay. Transport must use UTF-8.
  body text NOT NULL
);
ALTER TABLE public.whatsapp_message_send_intents ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.whatsapp_message_send_intents FROM PUBLIC,anon,authenticated,service_role;
GRANT SELECT ON public.whatsapp_message_send_intents TO service_role;

CREATE FUNCTION public.whatsapp_message_send_prepare(p_opportunity_id uuid, p_client_message_id uuid, p_text text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE
  actor uuid := public.current_usuario_id();
  l public.whatsapp_lead_links%ROWTYPE;
  c public.whatsapp_message_send_intents%ROWTYPE;
  assigned uuid; customer uuid; base integer; eid text; occurred timestamptz; payload text;
BEGIN
  IF NOT public.is_active_user() OR actor IS NULL OR NOT public.has_role('user') THEN
    RAISE EXCEPTION 'forbidden';
  END IF;
  -- Match take's authoritative assignment/admin rule, not client-supplied identity.
  -- Keep the receiver's link -> opportunity lock order and bind to that linked chat.
  SELECT * INTO l FROM public.whatsapp_lead_links WHERE opportunity_id=p_opportunity_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'chat_not_linked'; END IF;
  SELECT asignado_a,cliente_id INTO assigned,customer FROM public.oportunidades WHERE id=l.opportunity_id FOR UPDATE;
  IF NOT FOUND OR customer IS DISTINCT FROM l.customer_id THEN RAISE EXCEPTION 'chat_not_linked'; END IF;
  IF NOT (public.current_rol()='admin' OR assigned IS NOT DISTINCT FROM actor) THEN
    RAISE EXCEPTION 'forbidden';
  END IF;
  IF p_client_message_id IS NULL THEN RAISE EXCEPTION 'invalid_client_message_id'; END IF;
  IF p_text IS NULL OR char_length(p_text) NOT BETWEEN 1 AND 4096 THEN RAISE EXCEPTION 'invalid_text'; END IF;

  -- Serialize first calls even across different opportunities. Hash collisions only wait;
  -- the UUID primary key, not the hash, defines global idempotency. No second event is made.
  PERFORM pg_advisory_xact_lock(hashtextextended(p_client_message_id::text,18140000));
  SELECT * INTO c FROM public.whatsapp_message_send_intents WHERE client_message_id=p_client_message_id;
  IF FOUND THEN
    -- Never reveal another actor's intent, including to an otherwise authorized admin.
    IF c.actor_id<>actor THEN RAISE EXCEPTION 'forbidden'; END IF;
    IF c.opportunity_id<>l.opportunity_id OR c.conversation_id<>l.conversation_id OR c.text<>p_text THEN
      RAISE EXCEPTION 'client_message_id_conflict';
    END IF;
    RETURN jsonb_build_object('event_id',c.event_id,'body',c.body,'reused',true);
  END IF;
  SELECT version INTO base FROM public.whatsapp_ownership WHERE conversation_id=l.conversation_id;
  base := coalesce(base,0);
  eid := 'crm-'||gen_random_uuid()::text;
  occurred := date_trunc('second',clock_timestamp());
  -- to_json escapes all accepted text without trimming, including quotes/newlines/Unicode.
  payload := format('{"schema_version":1,"protocol_revision":"1.2","event_id":"%s","type":"message.send","occurred_at":"%s","data":{"crm_opportunity_id":"%s","crm_seller_id":"%s","client_message_id":"%s","ownership_version":%s,"text":%s}}',
    eid,to_char(occurred AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS"Z"'),l.opportunity_id,actor,p_client_message_id,base,to_json(p_text)::text);
  INSERT INTO public.whatsapp_message_send_intents(client_message_id,event_id,opportunity_id,conversation_id,actor_id,crm_seller_id,base_version,text,occurred_at,body)
    VALUES(p_client_message_id,eid,l.opportunity_id,l.conversation_id,actor,actor,base,p_text,occurred,payload);
  RETURN jsonb_build_object('event_id',eid,'body',payload,'reused',false);
END $$;
REVOKE ALL ON FUNCTION public.whatsapp_message_send_prepare(uuid,uuid,text) FROM PUBLIC,anon,service_role;
GRANT EXECUTE ON FUNCTION public.whatsapp_message_send_prepare(uuid,uuid,text) TO authenticated;
COMMIT;
