-- WhatsApp history of an opportunity: the message.new events stored for its conversation.
-- whatsapp_messages stays service_role only; browsers read it through this checked function,
-- with the same visibility as the lead panel (any active user).
BEGIN;
CREATE FUNCTION public.whatsapp_opportunity_messages(p_opportunity_id uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE conv text;
BEGIN
  IF NOT public.is_active_user() THEN RAISE EXCEPTION 'forbidden'; END IF;
  SELECT conversation_id INTO conv FROM public.whatsapp_lead_links WHERE opportunity_id=p_opportunity_id;
  IF NOT FOUND THEN RETURN NULL; END IF;
  RETURN (SELECT coalesce(jsonb_agg(jsonb_build_object(
      'message_id',m.external_message_id,'direction',m.content->>'direction','sender',m.content->>'sender',
      'text',m.content->>'text','sent_at',m.content->>'sent_at','crm_seller_id',m.content->>'crm_seller_id',
      'seller_name',u.nombre)
    ORDER BY (m.content->>'sent_at')::timestamptz, m.created_at, m.external_message_id),'[]'::jsonb)
    FROM public.whatsapp_messages m
    LEFT JOIN public.usuarios u ON u.id::text=m.content->>'crm_seller_id'
    WHERE m.conversation_id=conv);
END $$;
REVOKE ALL ON FUNCTION public.whatsapp_opportunity_messages(uuid) FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION public.whatsapp_opportunity_messages(uuid) TO authenticated;
COMMIT;
