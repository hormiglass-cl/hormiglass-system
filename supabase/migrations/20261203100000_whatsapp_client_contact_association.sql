-- A WhatsApp contact belongs to the client whose record has its phone number.
-- Phone-derived associations follow later phone edits; an association that a bot lead or a
-- CRM sale established ('lead') is never reassigned automatically. Two or more matching
-- clients associate nothing. The bot contract is unchanged.
BEGIN;

ALTER TABLE public.whatsapp_contacts
  ADD COLUMN customer_source text CHECK (customer_source IN ('lead','phone')),
  ADD CONSTRAINT whatsapp_contacts_customer_source_pair_check CHECK ((customer_id IS NULL) = (customer_source IS NULL)) NOT VALID;

-- Every existing association came from a bot lead or a CRM-created sale.
UPDATE public.whatsapp_contacts SET customer_source='lead' WHERE customer_id IS NOT NULL;
ALTER TABLE public.whatsapp_contacts VALIDATE CONSTRAINT whatsapp_contacts_customer_source_pair_check;

-- Digits of a phone; a 9-digit Chilean mobile (9XXXXXXXX) gains its 56 country code.
CREATE FUNCTION public.whatsapp_phone_digits(p_phone text) RETURNS text
LANGUAGE sql IMMUTABLE SET search_path=pg_catalog,pg_temp AS $$
  SELECT CASE WHEN d ~ '^9[0-9]{8}$' THEN '56'||d ELSE nullif(d,'') END
  FROM (SELECT regexp_replace(coalesce(p_phone,''),'[^0-9]','','g') AS d) x
$$;

CREATE INDEX whatsapp_contacts_customer_id_idx ON public.whatsapp_contacts(customer_id);
CREATE INDEX clientes_whatsapp_phone_digits_idx ON public.clientes(public.whatsapp_phone_digits(telefono));

-- Re-evaluate one contact. Never touches a 'lead' association or a contact whose
-- conversations already hold a sale link.
CREATE FUNCTION public.whatsapp_associate_contact(p_contact_id text) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE k public.whatsapp_contacts%ROWTYPE; digits text; match uuid; matches integer;
BEGIN
  SELECT * INTO k FROM public.whatsapp_contacts WHERE contact_id=p_contact_id;
  IF NOT FOUND OR k.customer_source='lead' OR EXISTS (SELECT 1 FROM public.whatsapp_contact_conversations e
      JOIN public.whatsapp_lead_links l USING (conversation_id) WHERE e.contact_id=p_contact_id) THEN
    RETURN;
  END IF;
  digits := public.whatsapp_phone_digits(k.phone);
  IF digits IS NOT NULL THEN
    PERFORM pg_advisory_xact_lock(hashtextextended('whatsapp-phone:'||k.phone,0));
    SELECT count(*), min(c.id::text)::uuid INTO matches, match FROM public.clientes c
      WHERE public.whatsapp_phone_digits(c.telefono)=digits;
    IF matches<>1 THEN match := NULL; END IF;
  END IF;
  UPDATE public.whatsapp_contacts
    SET customer_id=match, customer_source=CASE WHEN match IS NULL THEN NULL ELSE 'phone' END, updated_at=now()
    WHERE contact_id=p_contact_id AND customer_id IS DISTINCT FROM match;
END $$;

-- A client created or with an edited phone: contacts matching the old or new number, and
-- contacts associated with this client by phone, are re-evaluated.
CREATE FUNCTION public.whatsapp_client_phone_changed() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE cid text;
BEGIN
  IF TG_OP='UPDATE' AND public.whatsapp_phone_digits(OLD.telefono) IS NOT DISTINCT FROM public.whatsapp_phone_digits(NEW.telefono) THEN
    RETURN NULL;
  END IF;
  FOR cid IN SELECT k.contact_id FROM public.whatsapp_contacts k
    WHERE (k.customer_id=NEW.id AND k.customer_source='phone')
      OR public.whatsapp_phone_digits(k.phone) IN (public.whatsapp_phone_digits(NEW.telefono),
        CASE WHEN TG_OP='UPDATE' THEN public.whatsapp_phone_digits(OLD.telefono) END)
    ORDER BY k.contact_id
  LOOP
    PERFORM public.whatsapp_associate_contact(cid);
  END LOOP;
  RETURN NULL;
END $$;
CREATE TRIGGER whatsapp_client_phone_changed AFTER INSERT OR UPDATE OF telefono ON public.clientes
  FOR EACH ROW EXECUTE FUNCTION public.whatsapp_client_phone_changed();

-- The bot registered a contact or changed its phone.
CREATE FUNCTION public.whatsapp_contact_phone_changed() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
  IF TG_OP='UPDATE' AND OLD.phone IS NOT DISTINCT FROM NEW.phone THEN RETURN NULL; END IF;
  PERFORM public.whatsapp_associate_contact(NEW.contact_id);
  RETURN NULL;
END $$;
CREATE TRIGGER whatsapp_contact_phone_changed AFTER INSERT OR UPDATE OF phone ON public.whatsapp_contacts
  FOR EACH ROW EXECUTE FUNCTION public.whatsapp_contact_phone_changed();

-- A sale linked to one of the contact's conversations fixes the association to that sale's
-- customer, as the lead receiver and CRM-created sales already do when none is set.
CREATE FUNCTION public.whatsapp_contact_link_customer() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
  UPDATE public.whatsapp_contacts k SET customer_id=NEW.customer_id, customer_source='lead', updated_at=now()
    FROM public.whatsapp_contact_conversations e
    WHERE e.conversation_id=NEW.conversation_id AND k.contact_id=e.contact_id
      AND NEW.customer_id IS NOT NULL AND k.customer_source IS DISTINCT FROM 'lead'
      AND (k.customer_id IS NULL OR k.customer_source='phone');
  RETURN NULL;
END $$;
CREATE TRIGGER whatsapp_contact_link_customer AFTER INSERT ON public.whatsapp_lead_links
  FOR EACH ROW EXECUTE FUNCTION public.whatsapp_contact_link_customer();

-- Existing receiver/CRM writes set customer_id on a NULL association; record their source.
CREATE FUNCTION public.whatsapp_contact_customer_source() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
BEGIN
  IF NEW.customer_id IS NULL THEN NEW.customer_source := NULL;
  ELSIF NEW.customer_source IS NULL THEN NEW.customer_source := 'lead';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER whatsapp_contact_customer_source BEFORE INSERT OR UPDATE OF customer_id, customer_source ON public.whatsapp_contacts
  FOR EACH ROW EXECUTE FUNCTION public.whatsapp_contact_customer_source();

REVOKE ALL ON FUNCTION public.whatsapp_associate_contact(text), public.whatsapp_client_phone_changed(),
  public.whatsapp_contact_phone_changed(), public.whatsapp_contact_link_customer(),
  public.whatsapp_contact_customer_source() FROM PUBLIC, anon, authenticated, service_role;

-- Backfill: associate every contact without a client whose phone matches exactly one client.
SELECT public.whatsapp_associate_contact(contact_id) FROM public.whatsapp_contacts
  WHERE customer_id IS NULL AND phone IS NOT NULL ORDER BY contact_id;

COMMIT;
