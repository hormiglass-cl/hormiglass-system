-- handoff.resolved no longer releases the chat (bot agreement, 2026-12-10). A legacy conversation
-- without a 1.3 contact leaves the inbox when its case is resolved, so the seller could not release
-- it afterwards. Before resolving such a case, prepare its release through the existing
-- conversation command (same holder/admin rule and outbox) while the case is still open. A 1.3
-- conversation is never touched: its seller keeps the chat until «Liberar chat». Null when nothing
-- to release or the command is refused; the resolve continues either way.
BEGIN;

CREATE FUNCTION public.whatsapp_resolve_release(p_conversation_id text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
  IF NOT public.is_active_user() THEN RAISE EXCEPTION 'forbidden'; END IF;
  IF EXISTS (SELECT 1 FROM public.whatsapp_contact_conversations WHERE conversation_id=p_conversation_id)
      OR NOT EXISTS (SELECT 1 FROM public.whatsapp_ownership WHERE conversation_id=p_conversation_id
        AND owner='human' AND source='crm' AND crm_seller_id IS NOT NULL) THEN
    RETURN NULL;
  END IF;
  BEGIN
    RETURN public.whatsapp_conversation_chat_command(p_conversation_id,'chat.release');
  EXCEPTION WHEN raise_exception THEN
    RETURN NULL;
  END;
END $$;

REVOKE ALL ON FUNCTION public.whatsapp_resolve_release(text) FROM PUBLIC,anon,service_role;
GRANT EXECUTE ON FUNCTION public.whatsapp_resolve_release(text) TO authenticated;

COMMIT;
