-- Additive Conversations read model. Contacts and episodes are distinct identities; neither
-- ranking nor preview can select an opportunity, handoff, or holder for a contact.
BEGIN;
CREATE FUNCTION public.whatsapp_contact_inbox() RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE seller boolean := public.has_role('user');
BEGIN
  IF NOT public.is_active_user() THEN RAISE EXCEPTION 'forbidden'; END IF;
  RETURN (
    WITH legacy AS MATERIALIZED (
      SELECT row, ord, row->>'conversation_id' AS conversation_id
      FROM jsonb_array_elements(public.whatsapp_conversations()) WITH ORDINALITY AS l(row,ord)
    ), contacts AS (
      SELECT k.contact_id, k.progress, m.last_inbound_at,
        CASE k.state WHEN 'ready_to_quote' THEN 1 WHEN 'handed_off' THEN 2 WHEN 'seller_held' THEN 3
          WHEN 'qualifying' THEN 4 WHEN 'idle' THEN 5 ELSE 6 END AS priority,
        jsonb_build_object('kind','contact','contact_id',k.contact_id,
          'state',k.state,'progress',k.progress,'stage',k.stage,
          'contact_name',coalesce(k.name,customer.nombre,c.single->>'contact_name'),
          'phone',coalesce(k.phone,c.single->>'phone',customer.telefono),
          'episode_ids',e.ids,'contexts',c.rows,'handoffs',h.rows,'context',choice.target,
          'owner',coalesce(w.owner,CASE WHEN choice.target IS NOT NULL THEN c.single->>'owner' END,'bot'),
          'holder_name',CASE WHEN w.contact_id IS NOT NULL THEN holder.nombre
            WHEN choice.target IS NOT NULL THEN c.single->>'holder_name' END,
          'last_message',m.preview,'last_inbound_at',m.last_inbound_at)
        || CASE WHEN seller THEN jsonb_build_object('opportunity_link',jsonb_build_object(
          'can_create',e.ids<>'[]'::jsonb AND NOT public.whatsapp_contact_has_open_opportunity(k.contact_id)))
          ELSE '{}'::jsonb END AS row
      FROM public.whatsapp_contacts k
      LEFT JOIN public.clientes customer ON customer.id=k.customer_id
      LEFT JOIN public.whatsapp_contact_ownership w ON w.contact_id=k.contact_id
      LEFT JOIN public.usuarios holder ON holder.id=w.crm_seller_id
      CROSS JOIN LATERAL (
        SELECT coalesce(jsonb_agg(x.conversation_id ORDER BY x.conversation_id COLLATE "C"),'[]') AS ids
        FROM public.whatsapp_contact_conversations x WHERE x.contact_id=k.contact_id
      ) e
      CROSS JOIN LATERAL (
        -- Order the choices by alias, never by message activity. T3's scoped notice stays on
        -- the exact legacy opportunity row and is not aggregated at the contact level.
        SELECT coalesce(a.rows,'[]') AS rows, CASE WHEN jsonb_array_length(a.rows)=1 THEN a.rows->0 END AS single
        FROM (
          SELECT jsonb_agg(l.row ORDER BY l.conversation_id COLLATE "C",l.row->>'opportunity_id',l.ord) AS rows
          FROM public.whatsapp_contact_conversations x JOIN legacy l USING (conversation_id)
          WHERE x.contact_id=k.contact_id
        ) a
      ) c
      CROSS JOIN LATERAL (
        -- Reuse the existing actionable-handoff selector per episode. A historical sale can
        -- still own a live handoff; never point that action at the episode's replacement sale.
        SELECT coalesce(jsonb_agg(jsonb_build_object('conversation_id',x.conversation_id,
          'handoff_id',ho.external_handoff_id,'state',ho.state,'opportunity_id',scope.opportunity_id)
          ORDER BY x.conversation_id COLLATE "C"),'[]') AS rows
        FROM public.whatsapp_contact_conversations x
        CROSS JOIN LATERAL public.whatsapp_open_handoff(x.conversation_id) ho
        LEFT JOIN LATERAL (
          -- The unique current link or the explicitly linked retired sale, never both.
          SELECT l.opportunity_id
          FROM public.whatsapp_lead_links l
          WHERE l.conversation_id=x.conversation_id AND (NOT l.superseded OR l.opportunity_id=ho.opportunity_id)
            AND public.whatsapp_opportunity_can_manage_episode_handoff(l.opportunity_id,ho.external_handoff_id)
        ) scope ON true
        WHERE x.contact_id=k.contact_id AND ho.external_handoff_id IS NOT NULL
      ) h
      CROSS JOIN LATERAL (
        SELECT CASE WHEN c.single IS NOT NULL AND (jsonb_array_length(h.rows)=0 OR
          (jsonb_array_length(h.rows)=1 AND h.rows->0->'conversation_id'=c.single->'conversation_id'
            AND h.rows->0->'opportunity_id'=c.single->'opportunity_id'))
          THEN jsonb_build_object('conversation_id',c.single->'conversation_id','opportunity_id',c.single->'opportunity_id') END AS target
      ) choice
      LEFT JOIN LATERAL (
        SELECT jsonb_build_object('text',left(msg.content->>'text',200),'sender',msg.content->>'sender',
          'direction',msg.content->>'direction','sent_at',msg.content->>'sent_at') AS preview,
          max((msg.content->>'sent_at')::timestamptz) FILTER (WHERE msg.content->>'direction'='inbound') OVER () AS last_inbound_at
        FROM public.whatsapp_contact_conversations x JOIN public.whatsapp_messages msg USING (conversation_id)
        WHERE x.contact_id=k.contact_id
        ORDER BY (msg.content->>'sent_at')::timestamptz DESC NULLS LAST,msg.created_at DESC,msg.external_message_id DESC
        LIMIT 1
      ) m ON true
    )
    SELECT coalesce(jsonb_agg(row ORDER BY priority,progress DESC NULLS LAST,last_inbound_at DESC NULLS LAST,
      contact_id COLLATE "C",ord),'[]')
    FROM (
      SELECT row,priority,progress,last_inbound_at,contact_id,NULL::bigint AS ord FROM contacts
      UNION ALL
      SELECT jsonb_build_object('kind','legacy','legacy',l.row),7,NULL,NULL,NULL,l.ord
      FROM legacy l
      WHERE NOT EXISTS (SELECT 1 FROM public.whatsapp_contact_conversations x WHERE x.conversation_id=l.conversation_id)
    ) ordered
  );
END $$;

-- The older history APIs remain keyed by opportunity/episode. Keep the same safe message fields
-- here, adding the episode key and a discriminator for the closed lead entries.
CREATE FUNCTION public.whatsapp_contact_history(p_contact_id text) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
  IF NOT public.is_active_user() THEN RAISE EXCEPTION 'forbidden'; END IF;
  IF NOT EXISTS (SELECT 1 FROM public.whatsapp_contacts k WHERE k.contact_id=p_contact_id) THEN RETURN NULL; END IF;
  RETURN (
    SELECT coalesce(jsonb_agg(row ORDER BY at,received_at,kind,id),'[]')
    FROM (
      SELECT (m.content->>'sent_at')::timestamptz AS at,m.created_at AS received_at,'message' AS kind,m.external_message_id AS id,
        jsonb_build_object('kind','message','conversation_id',x.conversation_id,
          'message_id',m.external_message_id,'direction',m.content->>'direction','sender',m.content->>'sender',
          'text',m.content->>'text','sent_at',m.content->>'sent_at','crm_seller_id',m.content->>'crm_seller_id',
          'seller_name',u.nombre) AS row
      FROM public.whatsapp_contact_conversations x JOIN public.whatsapp_messages m USING (conversation_id)
      LEFT JOIN public.usuarios u ON u.id::text=m.content->>'crm_seller_id'
      WHERE x.contact_id=p_contact_id
      UNION ALL
      SELECT l.closed_at,l.received_at,'closed_lead',l.external_lead_id,
        jsonb_build_object('kind','closed_lead','conversation_id',l.conversation_id,
          'lead_id',l.external_lead_id,'outcome',l.outcome,'closed_at',l.closed_at,
          'title',l.content->>'title','requirement',l.content->>'requirement')
      FROM public.whatsapp_historical_leads l WHERE l.contact_id=p_contact_id
    ) entries
  );
END $$;

-- The existing checked state RPCs require an episode or opportunity. A contact-only chat must
-- refresh its holder and safe retry state without choosing a handoff or manufacturing an episode.
CREATE FUNCTION public.whatsapp_contact_inbox_chat_state(p_contact_id text) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE state jsonb;
BEGIN
  IF NOT public.is_active_user() OR public.current_usuario_id() IS NULL THEN RAISE EXCEPTION 'forbidden'; END IF;
  IF NOT EXISTS (SELECT 1 FROM public.whatsapp_contacts k WHERE k.contact_id=p_contact_id) THEN RETURN NULL; END IF;
  state := public.whatsapp_contact_chat_state(p_contact_id,NULL,false);
  IF NOT public.has_role('user') THEN
    state := jsonb_set(state,'{last_command}','null');
  END IF;
  RETURN state;
END $$;

REVOKE ALL ON FUNCTION public.whatsapp_contact_inbox(),public.whatsapp_contact_history(text),
  public.whatsapp_contact_inbox_chat_state(text) FROM PUBLIC,anon,service_role;
GRANT EXECUTE ON FUNCTION public.whatsapp_contact_inbox(),public.whatsapp_contact_history(text),
  public.whatsapp_contact_inbox_chat_state(text) TO authenticated;
COMMIT;
