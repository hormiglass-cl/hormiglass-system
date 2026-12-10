-- Second urgent alert (S3): a chat taken from the CRM whose customer is still waiting after
-- 2 business hours alerts its holder again, once per unanswered stretch (a reply starts a new
-- one). The stretch starts at the oldest unanswered customer message (whatsapp_contact_unanswered).
-- Business hours live in whatsapp_business_hours, Chile time; holidays are not modelled.
-- The admin escalation is deferred.
BEGIN;

CREATE TABLE public.whatsapp_business_hours (
  isodow smallint NOT NULL CHECK (isodow BETWEEN 1 AND 7),
  opens time NOT NULL,
  closes time NOT NULL,
  CHECK (opens<closes),
  PRIMARY KEY (isodow,opens),
  -- A day may have several shifts (lunch break); they must not overlap.
  EXCLUDE USING gist (int4range(isodow,isodow,'[]') WITH &&, tsrange('2000-01-01'::date+opens,'2000-01-01'::date+closes) WITH &&)
);
ALTER TABLE public.whatsapp_business_hours ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.whatsapp_business_hours FROM PUBLIC,anon,authenticated;
-- Official hours given by the company (2026-12-10); the website lists outdated ones.
-- Monday and Tuesday 8:00-13:00 and 14:00-18:00; Wednesday to Friday 8:00-13:00 and
-- 14:00-17:00; Saturday 8:00-14:00; Sunday closed.
INSERT INTO public.whatsapp_business_hours (isodow,opens,closes) VALUES
  (1,'08:00','13:00'),(1,'14:00','18:00'),(2,'08:00','13:00'),(2,'14:00','18:00'),
  (3,'08:00','13:00'),(3,'14:00','17:00'),(4,'08:00','13:00'),(4,'14:00','17:00'),
  (5,'08:00','13:00'),(5,'14:00','17:00'),(6,'08:00','14:00');

-- Business time between two instants, counted in America/Santiago.
CREATE FUNCTION public.whatsapp_business_time(p_from timestamptz, p_to timestamptz) RETURNS interval
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
  SELECT coalesce(sum(greatest(
      least(p_to,(d::date+h.closes) AT TIME ZONE 'America/Santiago')
      - greatest(p_from,(d::date+h.opens) AT TIME ZONE 'America/Santiago'),interval '0')),interval '0')
  FROM generate_series((p_from AT TIME ZONE 'America/Santiago')::date,
    (p_to AT TIME ZONE 'America/Santiago')::date,interval '1 day') d
  JOIN public.whatsapp_business_hours h ON h.isodow=extract(isodow FROM d)
  WHERE p_to>p_from
$$;
REVOKE ALL ON FUNCTION public.whatsapp_business_time(timestamptz,timestamptz) FROM PUBLIC,anon,authenticated,service_role;

CREATE FUNCTION public.whatsapp_held_chat_reminders(p_now timestamptz DEFAULT now()) RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE k record; waiting record; entity text; conversation text; sent integer := 0;
BEGIN
  -- One run at a time; a run that finds another in progress leaves the work to it.
  IF NOT pg_try_advisory_xact_lock(174931,4) THEN RETURN 0; END IF;
  FOR k IN SELECT w.contact_id,w.crm_seller_id FROM public.whatsapp_contact_ownership w
      WHERE w.owner='human' AND w.source='crm' AND w.crm_seller_id IS NOT NULL ORDER BY w.contact_id COLLATE "C"
  LOOP
    BEGIN
      SELECT * INTO waiting FROM public.whatsapp_contact_unanswered(k.contact_id);
      CONTINUE WHEN waiting.count=0 OR waiting.since IS NULL
        OR public.whatsapp_business_time(waiting.since,p_now)<interval '2 hours';
      entity := 'whatsapp_contact_reminder:'||k.contact_id;
      CONTINUE WHEN EXISTS (SELECT 1 FROM public.notificaciones n WHERE n.usuario_id=k.crm_seller_id
        AND n.tipo='whatsapp_urgente' AND n.entidad_relacionada=entity AND n.fecha>=waiting.since);
      SELECT m.conversation_id INTO conversation
      FROM public.whatsapp_contact_conversations x JOIN public.whatsapp_messages m USING (conversation_id)
      WHERE x.contact_id=k.contact_id AND m.content->>'direction'='inbound'
      ORDER BY (m.content->>'sent_at')::timestamptz DESC LIMIT 1;
      INSERT INTO public.notificaciones(usuario_id,mensaje,tipo,entidad_relacionada,link_url,fecha)
      VALUES (k.crm_seller_id,'Urgente: '||public.whatsapp_contact_alert_name(k.contact_id)
          ||' lleva más de 2 horas hábiles esperando respuesta por WhatsApp.',
        'whatsapp_urgente',entity,'/conversaciones?conversacion='||conversation,p_now);
      sent := sent+1;
    EXCEPTION WHEN OTHERS THEN
      RAISE WARNING 'whatsapp reminder skipped for %: %',k.contact_id,SQLERRM;
    END;
  END LOOP;
  RETURN sent;
END $$;
REVOKE ALL ON FUNCTION public.whatsapp_held_chat_reminders(timestamptz) FROM PUBLIC,anon,authenticated,service_role;

-- Every 10 minutes where pg_cron exists (Supabase); local test databases have no scheduler.
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_available_extensions WHERE name='pg_cron') THEN
    CREATE EXTENSION IF NOT EXISTS pg_cron WITH SCHEMA pg_catalog;
    IF NOT EXISTS (SELECT 1 FROM cron.job WHERE jobname='whatsapp_held_chat_reminders') THEN
      PERFORM cron.schedule('whatsapp_held_chat_reminders','*/10 * * * *','SELECT public.whatsapp_held_chat_reminders();');
    END IF;
  END IF;
END $$;

COMMIT;
