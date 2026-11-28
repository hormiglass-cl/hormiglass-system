-- A case card names its episode independently of the sale's historical lead link.
BEGIN;

CREATE FUNCTION public.whatsapp_episode_handoff_target(p_opportunity_id uuid, p_conversation_id text)
RETURNS public.whatsapp_handoffs LANGUAGE plpgsql STABLE SET search_path=pg_catalog,pg_temp AS $$
DECLARE actor uuid := public.current_usuario_id(); assigned uuid; origin text; h public.whatsapp_handoffs;
BEGIN
  IF NOT public.is_active_user() OR actor IS NULL OR NOT public.has_role('user') THEN RAISE EXCEPTION 'forbidden'; END IF;
  SELECT o.asignado_a, l.conversation_id INTO assigned, origin
  FROM public.whatsapp_lead_links l JOIN public.oportunidades o ON o.id=l.opportunity_id
  WHERE l.opportunity_id=p_opportunity_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'chat_not_linked'; END IF;
  IF NOT (public.current_rol()='admin' OR assigned IS NOT DISTINCT FROM actor) THEN RAISE EXCEPTION 'forbidden'; END IF;

  h := public.whatsapp_open_handoff(p_conversation_id);
  IF h.external_handoff_id IS NULL THEN RETURN NULL; END IF;
  IF origin=p_conversation_id THEN
    -- A later-episode association takes precedence over an episode-local alias. Otherwise,
    -- preserve the existing predicate for current/unbound and explicitly linked retired sales.
    IF EXISTS (SELECT 1 FROM public.whatsapp_lead_links l
        WHERE l.opportunity_id=h.opportunity_id AND l.conversation_id<>p_conversation_id)
      OR NOT public.whatsapp_opportunity_can_manage_episode_handoff(p_opportunity_id,h.external_handoff_id) THEN RETURN NULL; END IF;
  ELSIF h.opportunity_id IS DISTINCT FROM p_opportunity_id THEN
    RETURN NULL;
  END IF;
  RETURN h;
END $$;

CREATE FUNCTION public.whatsapp_episode_handoff_state(p_opportunity_id uuid, p_conversation_id text) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE h public.whatsapp_handoffs;
BEGIN
  h := public.whatsapp_episode_handoff_target(p_opportunity_id,p_conversation_id);
  RETURN jsonb_build_object('handoff',CASE WHEN h.external_handoff_id IS NOT NULL
    THEN jsonb_build_object('handoff_id',h.external_handoff_id,'state',h.state) END,
    'can_manage_handoff',h.external_handoff_id IS NOT NULL);
END $$;

CREATE FUNCTION public.whatsapp_episode_handoff_command(p_opportunity_id uuid, p_conversation_id text,
  p_type text, p_expected_handoff_id text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE actor uuid := public.current_usuario_id(); h public.whatsapp_handoffs;
BEGIN
  IF NOT public.is_active_user() OR actor IS NULL OR NOT public.has_role('user') THEN RAISE EXCEPTION 'forbidden'; END IF;
  IF p_type IS NULL OR p_type NOT IN ('handoff.acknowledged','handoff.resolved') OR p_expected_handoff_id IS NULL
    OR p_expected_handoff_id !~ '^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$' THEN RAISE EXCEPTION 'invalid_command'; END IF;
  PERFORM pg_advisory_xact_lock(174931,1);
  h := public.whatsapp_episode_handoff_target(p_opportunity_id,p_conversation_id);
  IF h.external_handoff_id IS NULL THEN RAISE EXCEPTION 'no_open_handoff'; END IF;
  IF h.external_handoff_id IS DISTINCT FROM p_expected_handoff_id THEN RAISE EXCEPTION 'handoff_changed'; END IF;
  RETURN public.whatsapp_handoff_prepare(h,p_opportunity_id,p_type,actor);
END $$;

REVOKE ALL ON FUNCTION public.whatsapp_episode_handoff_target(uuid,text),public.whatsapp_episode_handoff_state(uuid,text),
  public.whatsapp_episode_handoff_command(uuid,text,text,text) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.whatsapp_episode_handoff_state(uuid,text),
  public.whatsapp_episode_handoff_command(uuid,text,text,text) TO authenticated;

-- Only patch the case-card opportunity projection; history, ordering, notices and grants stay put.
DO $migration$
DECLARE definition text := pg_get_functiondef('public.whatsapp_contact_inbox()'::regprocedure);
  projection constant text := $old$'opportunity_id',scope.opportunity_id$old$;
  scope_at constant text := $old$        LEFT JOIN LATERAL (
          -- The unique current link or the explicitly linked retired sale, never both.$old$;
  scope_end constant text := $old$        ) scope ON true$old$;
  fragment text;
BEGIN
  FOREACH fragment IN ARRAY ARRAY[projection,scope_at,scope_end] LOOP
    IF position(fragment IN definition)=0 OR position(fragment IN substring(definition FROM
        position(fragment IN definition)+length(fragment)))>0 THEN
      RAISE EXCEPTION 'whatsapp contact inbox prerequisite function drift';
    END IF;
  END LOOP;
  definition := replace(definition,projection,$new$'opportunity_id',coalesce(persisted.opportunity_id,scope.opportunity_id)$new$);
  definition := replace(definition,scope_at,$new$        -- If this case names a sale from another episode, retain that exact association.
        LEFT JOIN public.whatsapp_lead_links persisted ON persisted.opportunity_id=ho.opportunity_id
          AND persisted.conversation_id<>x.conversation_id
        LEFT JOIN LATERAL (
          -- The unique current link or the explicitly linked retired sale, never both.$new$);
  EXECUTE replace(definition,scope_end,'        ) scope ON persisted.opportunity_id IS NULL');
END $migration$;
COMMIT;
