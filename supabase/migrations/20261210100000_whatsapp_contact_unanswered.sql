-- Customer messages still waiting for a reply, per WhatsApp contact (all of its episodes). A
-- message counts while no outbound message (seller, bot or system) was sent after it; opening the
-- chat never clears it. `since` is the oldest waiting message, for the urgent alert escalation.
BEGIN;

CREATE FUNCTION public.whatsapp_contact_unanswered(p_contact_id text, OUT count integer, OUT since timestamptz)
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
  WITH messages AS (
    SELECT m.content->>'direction' AS direction, (m.content->>'sent_at')::timestamptz AS at
    FROM public.whatsapp_contact_conversations x JOIN public.whatsapp_messages m USING (conversation_id)
    WHERE x.contact_id=p_contact_id
  ), replied AS (
    SELECT max(at) AS at FROM messages WHERE direction='outbound'
  )
  SELECT count(*)::integer, min(m.at)
  FROM messages m, replied r
  WHERE m.direction='inbound' AND (r.at IS NULL OR m.at>r.at)
$$;
REVOKE ALL ON FUNCTION public.whatsapp_contact_unanswered(text) FROM PUBLIC,anon,authenticated,service_role;

-- Add the count to the inbox row; ordering, history and grants stay put.
DO $migration$
DECLARE definition text := pg_get_functiondef('public.whatsapp_contact_inbox()'::regprocedure);
  fragment constant text := $old$'last_message',m.preview,'last_inbound_at',m.last_inbound_at)$old$;
BEGIN
  IF position(fragment IN definition)=0 OR position(fragment IN substring(definition FROM
      position(fragment IN definition)+length(fragment)))>0 THEN
    RAISE EXCEPTION 'whatsapp contact inbox prerequisite function drift';
  END IF;
  EXECUTE replace(definition,fragment,$new$'last_message',m.preview,'last_inbound_at',m.last_inbound_at,
          'unanswered',(public.whatsapp_contact_unanswered(k.contact_id)).count)$new$);
END $migration$;

COMMIT;
