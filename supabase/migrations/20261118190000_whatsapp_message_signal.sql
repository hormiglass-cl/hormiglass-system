-- Real-time nudge for the opportunity chat. When a message.new is stored, publish a
-- content-free signal on a private Realtime topic. Browsers react by re-reading the history
-- through the checked whatsapp_opportunity_messages RPC, so message text never travels on
-- Realtime and whatsapp_messages stays closed to clients.
BEGIN;
CREATE FUNCTION public.whatsapp_message_signal() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE opp uuid;
BEGIN
  SELECT opportunity_id INTO opp FROM public.whatsapp_lead_links WHERE conversation_id=NEW.conversation_id;
  IF opp IS NOT NULL THEN
    PERFORM realtime.send('{}'::jsonb, 'message', 'whatsapp:opp:'||opp::text, true);
  END IF;
  RETURN NULL;
EXCEPTION WHEN OTHERS THEN
  -- A signal is best-effort: storing the customer's message must never fail because of it.
  RETURN NULL;
END $$;
REVOKE ALL ON FUNCTION public.whatsapp_message_signal() FROM PUBLIC,anon,authenticated,service_role;

CREATE TRIGGER whatsapp_message_signal AFTER INSERT ON public.whatsapp_messages
  FOR EACH ROW EXECUTE FUNCTION public.whatsapp_message_signal();

-- Same visibility as the history RPC: any active user may listen to these topics, nothing else.
CREATE POLICY whatsapp_message_signal_listen ON realtime.messages FOR SELECT TO authenticated
  USING (realtime.topic() LIKE 'whatsapp:opp:%' AND public.is_active_user());
COMMIT;
