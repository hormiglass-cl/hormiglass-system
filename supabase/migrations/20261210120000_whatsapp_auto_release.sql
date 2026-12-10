-- Seller-held chats return to the bot when the client's process ends: the sale is lost, or a won
-- sale reaches Finalizado/Entregado (prod_finalizado / rev_entregado), and the client has no other
-- active sale. Only chats taken from the CRM. The decision comes from stored state alone, so any
-- active CRM user who closes the sale (sales or production staff) may trigger it. The release is
-- prepared as the holder, through the same contact command path as «Liberar chat»; the caller's
-- session is restored afterwards. A holder who can no longer act keeps the chat (admins release).
BEGIN;

CREATE FUNCTION public.whatsapp_sale_ends_chat(p_lost_at timestamptz, p_stage text) RETURNS boolean
LANGUAGE sql IMMUTABLE SET search_path=pg_catalog,pg_temp AS $$
  SELECT p_lost_at IS NOT NULL OR coalesce(p_stage,'') IN ('prod_finalizado','rev_entregado')
$$;

-- Active: not lost and the process not finished (postventa counts as finished).
CREATE FUNCTION public.whatsapp_sale_is_active(p_lost_at timestamptz, p_stage text) RETURNS boolean
LANGUAGE sql IMMUTABLE SET search_path=pg_catalog,pg_temp AS $$
  SELECT p_lost_at IS NULL AND coalesce(p_stage,'') NOT IN ('prod_finalizado','rev_entregado','rev_postventa')
$$;

CREATE FUNCTION public.whatsapp_opportunity_auto_release(p_opportunity_id uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE o public.oportunidades%ROWTYPE; k record; caller text; caller_claims text; holder_auth uuid; prepared jsonb; commands jsonb := '[]';
BEGIN
  IF NOT public.is_active_user() THEN RAISE EXCEPTION 'forbidden'; END IF;
  SELECT * INTO o FROM public.oportunidades WHERE id=p_opportunity_id;
  IF NOT FOUND OR NOT public.whatsapp_sale_ends_chat(o.perdida_at,o.estado_pipeline::text) THEN RETURN commands; END IF;
  -- Supabase may read the session from either setting; act as the holder in both, restore both.
  caller := current_setting('request.jwt.claim.sub',true);
  caller_claims := current_setting('request.jwt.claims',true);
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
  RETURN commands;
END $$;

REVOKE ALL ON FUNCTION public.whatsapp_sale_ends_chat(timestamptz,text),public.whatsapp_sale_is_active(timestamptz,text)
  FROM PUBLIC,anon,authenticated,service_role;
REVOKE ALL ON FUNCTION public.whatsapp_opportunity_auto_release(uuid) FROM PUBLIC,anon,service_role;
GRANT EXECUTE ON FUNCTION public.whatsapp_opportunity_auto_release(uuid) TO authenticated;

COMMIT;
