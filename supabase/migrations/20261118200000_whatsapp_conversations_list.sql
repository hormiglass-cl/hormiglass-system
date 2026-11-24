-- Conversations page on real data: every opportunity linked to a WhatsApp conversation, newest
-- activity first, with who attends the chat and its last message. whatsapp_* tables stay closed
-- to clients; browsers read this checked function with the same visibility as the lead panel
-- and the opportunity history (any active user). Sending still needs the assigned seller or an admin.
BEGIN;
CREATE FUNCTION public.whatsapp_conversations() RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=public,pg_temp AS $$
BEGIN
  IF NOT public.is_active_user() THEN RAISE EXCEPTION 'forbidden'; END IF;
  RETURN coalesce((SELECT jsonb_agg(row ORDER BY (row->'last_message'->>'sent_at') DESC NULLS LAST, row->>'opportunity_id') FROM (
    SELECT jsonb_build_object(
      'opportunity_id', o.id,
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
  ) q), '[]'::jsonb);
END $$;
REVOKE ALL ON FUNCTION public.whatsapp_conversations() FROM PUBLIC,anon,service_role;
GRANT EXECUTE ON FUNCTION public.whatsapp_conversations() TO authenticated;
COMMIT;
