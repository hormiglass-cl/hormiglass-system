-- The WhatsApp contacts of an opportunity's client, so every sale of that client can show
-- the client's chat history. Read-only; same visibility as whatsapp_contact_history.
BEGIN;

CREATE FUNCTION public.whatsapp_opportunity_client_contacts(p_opportunity_id uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE o public.oportunidades%ROWTYPE;
BEGIN
  IF NOT public.is_active_user() THEN RAISE EXCEPTION 'forbidden'; END IF;
  SELECT * INTO o FROM public.oportunidades WHERE id=p_opportunity_id;
  IF NOT FOUND THEN RETURN NULL; END IF;
  RETURN jsonb_build_object('contacts', (
    SELECT coalesce(jsonb_agg(jsonb_build_object(
        'contact_id', k.contact_id, 'name', k.name, 'phone', k.phone,
        'linked', EXISTS (SELECT 1 FROM public.whatsapp_contact_conversations e
          JOIN public.whatsapp_lead_links l USING (conversation_id)
          WHERE e.contact_id=k.contact_id AND l.opportunity_id=o.id AND NOT l.superseded),
        'serving', (SELECT jsonb_build_object('opportunity_id', s.id, 'codigo', s.codigo)
          FROM public.whatsapp_contact_conversations e
          JOIN public.whatsapp_lead_links l USING (conversation_id)
          JOIN public.oportunidades s ON s.id=l.opportunity_id
          WHERE e.contact_id=k.contact_id AND NOT l.superseded AND s.perdida_at IS NULL
            AND coalesce(s.estado_pipeline::text,'') NOT IN ('entregada','prod_finalizado','rev_entregado','rev_postventa')
          ORDER BY s.created_at DESC NULLS LAST, s.id LIMIT 1))
      ORDER BY k.updated_at DESC, k.contact_id), '[]'::jsonb)
    FROM public.whatsapp_contacts k
    WHERE (o.cliente_id IS NOT NULL AND k.customer_id=o.cliente_id)
      OR EXISTS (SELECT 1 FROM public.whatsapp_contact_conversations e
        JOIN public.whatsapp_lead_links l USING (conversation_id)
        WHERE e.contact_id=k.contact_id AND l.opportunity_id=o.id)));
END $$;

REVOKE ALL ON FUNCTION public.whatsapp_opportunity_client_contacts(uuid) FROM PUBLIC, anon, service_role;
GRANT EXECUTE ON FUNCTION public.whatsapp_opportunity_client_contacts(uuid) TO authenticated;

COMMIT;
