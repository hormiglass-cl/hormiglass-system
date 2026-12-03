-- Which WhatsApp conversation a new CRM sale can take over, or NULL. Only a sale nobody linked yet,
-- whose client has exactly one associated contact that serves no open sale, and only for the
-- assigned seller or an admin. The link itself stays whatsapp_existing_opportunity_link (same
-- notice to the bot); it also releases the latest conversation when that one's sale is closed.
BEGIN;

CREATE FUNCTION public.whatsapp_opportunity_chat_target(p_opportunity_id uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE o public.oportunidades%ROWTYPE; contact text; contacts integer; episode text;
BEGIN
  IF NOT public.is_active_user() THEN RAISE EXCEPTION 'forbidden'; END IF;
  SELECT * INTO o FROM public.oportunidades WHERE id=p_opportunity_id;
  IF NOT FOUND OR o.cliente_id IS NULL OR o.asignado_a IS NULL
    OR (o.asignado_a IS DISTINCT FROM public.current_usuario_id() AND NOT public.has_role('admin'))
    OR o.perdida_at IS NOT NULL OR o.estado_pipeline IS NULL
    OR o.estado_pipeline::text IN ('entregada','prod_finalizado','rev_entregado','rev_postventa')
    OR EXISTS (SELECT 1 FROM public.whatsapp_lead_links WHERE opportunity_id=o.id)
    OR EXISTS (SELECT 1 FROM public.whatsapp_crm_outbox WHERE opportunity_id=o.id AND type='contact.opportunity_linked') THEN
    RETURN NULL;
  END IF;
  SELECT count(*), min(contact_id) INTO contacts, contact FROM public.whatsapp_contacts WHERE customer_id=o.cliente_id;
  IF contacts<>1 OR public.whatsapp_contact_has_open_opportunity(contact) THEN RETURN NULL; END IF;
  SELECT conversation_id INTO episode FROM public.whatsapp_contact_conversations
    WHERE contact_id=contact ORDER BY created_at DESC, conversation_id DESC LIMIT 1;
  IF episode IS NULL THEN RETURN NULL; END IF;
  RETURN jsonb_build_object('contact_id', contact, 'conversation_id', episode);
END $$;

REVOKE ALL ON FUNCTION public.whatsapp_opportunity_chat_target(uuid) FROM PUBLIC, anon, service_role;
GRANT EXECUTE ON FUNCTION public.whatsapp_opportunity_chat_target(uuid) TO authenticated;

COMMIT;
