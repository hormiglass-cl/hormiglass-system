-- Every sale of a WhatsApp contact's client, for the inbox client card. Read-only; the chat is the
-- client's, so the card shows all of the client's sales, not only the one the bot serves. `serving`
-- marks the open sale the contact's chat is linked to (same rule as whatsapp_opportunity_client_contacts).
BEGIN;

CREATE FUNCTION public.whatsapp_contact_client_opportunities(p_contact_id text) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE k public.whatsapp_contacts%ROWTYPE; served uuid;
BEGIN
  IF NOT public.is_active_user() THEN RAISE EXCEPTION 'forbidden'; END IF;
  SELECT * INTO k FROM public.whatsapp_contacts WHERE contact_id=p_contact_id;
  IF NOT FOUND THEN RETURN NULL; END IF;
  SELECT s.id INTO served
  FROM public.whatsapp_contact_conversations e
  JOIN public.whatsapp_lead_links l USING (conversation_id)
  JOIN public.oportunidades s ON s.id=l.opportunity_id
  WHERE e.contact_id=k.contact_id AND NOT l.superseded AND s.perdida_at IS NULL
    AND coalesce(s.estado_pipeline::text,'') NOT IN ('entregada','prod_finalizado','rev_entregado','rev_postventa')
  ORDER BY s.created_at DESC NULLS LAST, s.id LIMIT 1;
  RETURN jsonb_build_object('customer_id', k.customer_id, 'opportunities', (
    SELECT coalesce(jsonb_agg(jsonb_build_object(
        'opportunity_id', o.id, 'code', o.codigo, 'title', o.titulo, 'stage', o.estado_pipeline,
        'lost', o.perdida_at IS NOT NULL, 'serving', o.id IS NOT DISTINCT FROM served)
      ORDER BY o.created_at DESC NULLS LAST, o.id), '[]'::jsonb)
    FROM public.oportunidades o
    WHERE (k.customer_id IS NOT NULL AND o.cliente_id=k.customer_id)
      OR EXISTS (SELECT 1 FROM public.whatsapp_contact_conversations e
        JOIN public.whatsapp_lead_links l USING (conversation_id)
        WHERE e.contact_id=k.contact_id AND l.opportunity_id=o.id)));
END $$;

REVOKE ALL ON FUNCTION public.whatsapp_contact_client_opportunities(text) FROM PUBLIC, anon, service_role;
GRANT EXECUTE ON FUNCTION public.whatsapp_contact_client_opportunities(text) TO authenticated;

COMMIT;
