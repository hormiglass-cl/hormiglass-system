-- Seller-held chats: the bot stays silent, so a customer message waits for the holder. Alert the
-- holder as urgent (tipo 'whatsapp_urgente'), once while that alert is unread. Only chats taken
-- from the CRM; ClickUp keeps its own rules. History imports never alert. An alert failure never
-- blocks storing the message. Two messages stored at the same instant may both alert; that is
-- harmless and avoids taking a lock inside the receiver's transaction.
BEGIN;

CREATE FUNCTION public.whatsapp_contact_alert_name(p_contact_id text) RETURNS text
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
  SELECT coalesce(nullif(btrim(k.name),''),nullif(btrim(c.nombre),''),k.phone,'Un cliente')
  FROM public.whatsapp_contacts k LEFT JOIN public.clientes c ON c.id=k.customer_id
  WHERE k.contact_id=p_contact_id
$$;
REVOKE ALL ON FUNCTION public.whatsapp_contact_alert_name(text) FROM PUBLIC,anon,authenticated,service_role;

CREATE FUNCTION public.whatsapp_held_chat_alert() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE contact text; holder uuid; entity text;
BEGIN
  IF NEW.content->>'direction' IS DISTINCT FROM 'inbound' OR NEW.historical IS TRUE THEN RETURN NULL; END IF;
  BEGIN
    SELECT x.contact_id,w.crm_seller_id INTO contact,holder
    FROM public.whatsapp_contact_conversations x
    JOIN public.whatsapp_contact_ownership w ON w.contact_id=x.contact_id
    WHERE x.conversation_id=NEW.conversation_id AND w.owner='human' AND w.source='crm' AND w.crm_seller_id IS NOT NULL;
    IF holder IS NULL THEN RETURN NULL; END IF;
    entity := 'whatsapp_contact:'||contact;
    IF NOT EXISTS (SELECT 1 FROM public.notificaciones n WHERE n.usuario_id=holder AND n.tipo='whatsapp_urgente'
        AND n.entidad_relacionada=entity AND n.leido IS NOT TRUE) THEN
      INSERT INTO public.notificaciones(usuario_id,mensaje,tipo,entidad_relacionada,link_url)
      VALUES (holder,'Urgente: '||public.whatsapp_contact_alert_name(contact)||' escribió por WhatsApp y espera respuesta.',
        'whatsapp_urgente',entity,'/conversaciones?conversacion='||NEW.conversation_id);
    END IF;
  EXCEPTION WHEN OTHERS THEN
    RAISE WARNING 'whatsapp urgent alert skipped: %', SQLERRM;
  END;
  RETURN NULL;
END $$;
REVOKE ALL ON FUNCTION public.whatsapp_held_chat_alert() FROM PUBLIC,anon,authenticated,service_role;

CREATE TRIGGER whatsapp_held_chat_alert AFTER INSERT ON public.whatsapp_messages
  FOR EACH ROW EXECUTE FUNCTION public.whatsapp_held_chat_alert();

COMMIT;
