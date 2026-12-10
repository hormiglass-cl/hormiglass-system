-- The bot accepts an optional `reason` on chat.release (bot reply, 2026-12-10). Every release the
-- CRM prepares now carries one: seller_released when the holder releases, admin_released when
-- someone else (an admin) does, and opportunity_lost / opportunity_finished when the sale closes
-- (set by whatsapp_opportunity_auto_release for the commands it prepares). The reason is
-- informational for the bot; chat.take never carries it. A reused outbox row keeps its bytes.
BEGIN;

CREATE FUNCTION public.whatsapp_release_reason(p_seller uuid, p_actor uuid) RETURNS text
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
  SELECT CASE
    WHEN current_setting('whatsapp.release_reason',true) IN ('opportunity_lost','opportunity_finished')
      THEN current_setting('whatsapp.release_reason',true)
    WHEN p_seller IS NOT DISTINCT FROM p_actor THEN 'seller_released'
    ELSE 'admin_released' END
$$;
REVOKE ALL ON FUNCTION public.whatsapp_release_reason(uuid,uuid) FROM PUBLIC,anon,authenticated,service_role;

DO $migration$
DECLARE fn regprocedure; body text;
  anchor constant text := '  INSERT INTO public.whatsapp_crm_outbox(event_id,type,';
  addition constant text := $add$  IF p_type='chat.release' THEN
    payload := left(payload,length(payload)-2)||format(',"reason":"%s"}}',public.whatsapp_release_reason(seller,actor));
  END IF;
$add$;
BEGIN
  FOREACH fn IN ARRAY ARRAY['public.whatsapp_contact_chat_prepare(text,text,text,uuid)'::regprocedure,
    'public.whatsapp_conversation_chat_command(text,text)'::regprocedure,
    'public.whatsapp_chat_command(uuid,text)'::regprocedure] LOOP
    body := pg_get_functiondef(fn);
    IF (length(body)-length(replace(body,anchor,'')))/length(anchor)<>1 OR position('}}'',' IN body)=0 THEN
      RAISE EXCEPTION 'whatsapp release reason prerequisite function drift: %',fn;
    END IF;
    EXECUTE replace(body,anchor,addition||anchor);
  END LOOP;
END $migration$;

CREATE OR REPLACE FUNCTION public.whatsapp_opportunity_auto_release(p_opportunity_id uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE o public.oportunidades%ROWTYPE; k record; caller text; caller_claims text; holder_auth uuid; prepared jsonb; commands jsonb := '[]';
BEGIN
  IF NOT public.is_active_user() THEN RAISE EXCEPTION 'forbidden'; END IF;
  SELECT * INTO o FROM public.oportunidades WHERE id=p_opportunity_id;
  IF NOT FOUND OR NOT public.whatsapp_sale_ends_chat(o.perdida_at,o.estado_pipeline::text) THEN RETURN commands; END IF;
  -- Supabase may read the session from either setting; act as the holder in both, restore both.
  caller := current_setting('request.jwt.claim.sub',true);
  caller_claims := current_setting('request.jwt.claims',true);
  -- Tells the prepared chat.release why the chat goes back (see whatsapp_release_reason).
  PERFORM set_config('whatsapp.release_reason',
    CASE WHEN o.perdida_at IS NOT NULL THEN 'opportunity_lost' ELSE 'opportunity_finished' END,true);
  FOR k IN
    SELECT w.contact_id,w.crm_seller_id
    FROM public.whatsapp_contacts c JOIN public.whatsapp_contact_ownership w USING (contact_id)
    WHERE w.owner='human' AND w.source='crm' AND w.crm_seller_id IS NOT NULL
      AND ((o.cliente_id IS NOT NULL AND c.customer_id=o.cliente_id) OR EXISTS (
        SELECT 1 FROM public.whatsapp_contact_conversations x JOIN public.whatsapp_lead_links l USING (conversation_id)
        WHERE x.contact_id=c.contact_id AND l.opportunity_id=o.id))
      AND NOT EXISTS (
        SELECT 1 FROM public.oportunidades other
        WHERE other.id<>o.id AND public.whatsapp_sale_is_active(other.perdida_at,other.estado_pipeline::text)
          AND ((c.customer_id IS NOT NULL AND other.cliente_id=c.customer_id) OR EXISTS (
            SELECT 1 FROM public.whatsapp_contact_conversations x JOIN public.whatsapp_lead_links l USING (conversation_id)
            WHERE x.contact_id=c.contact_id AND l.opportunity_id=other.id)))
    ORDER BY w.contact_id COLLATE "C"
  LOOP
    SELECT u.auth_id INTO holder_auth FROM public.usuarios u WHERE u.id=k.crm_seller_id AND u.activo;
    CONTINUE WHEN holder_auth IS NULL;
    BEGIN
      PERFORM set_config('request.jwt.claim.sub',holder_auth::text,true);
      PERFORM set_config('request.jwt.claims',jsonb_set(coalesce(nullif(caller_claims,'')::jsonb,'{}'),'{sub}',to_jsonb(holder_auth::text))::text,true);
      prepared := public.whatsapp_contact_chat_prepare(k.contact_id,'chat.release',NULL,NULL);
      commands := commands || jsonb_build_array(prepared);
    EXCEPTION WHEN OTHERS THEN
      -- In progress, refused or no longer held: the holder or an admin can still release.
      NULL;
    END;
    PERFORM set_config('request.jwt.claim.sub',coalesce(caller,''),true);
    PERFORM set_config('request.jwt.claims',coalesce(caller_claims,''),true);
  END LOOP;
  PERFORM set_config('whatsapp.release_reason','',true);
  RETURN commands;
END $$;

COMMIT;
