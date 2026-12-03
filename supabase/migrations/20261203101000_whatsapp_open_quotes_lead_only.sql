-- The bot keeps seeing only the customer a bot lead or a CRM sale established. A contact the
-- CRM associated by phone (customer_source 'phone', 20261203100000) stays customer_not_linked
-- for the bot, exactly as before that association existed. Same body otherwise.
BEGIN;

CREATE OR REPLACE FUNCTION public.whatsapp_open_quotes(p_contact_id text) RETURNS jsonb
LANGUAGE sql STABLE SECURITY INVOKER SET search_path = pg_catalog, pg_temp AS $$
  WITH contact AS (
    SELECT contact_id, CASE WHEN customer_source = 'lead' THEN customer_id END AS customer_id
    FROM public.whatsapp_contacts WHERE contact_id = p_contact_id
  ), candidates AS (
    SELECT customer_id FROM contact WHERE customer_id IS NOT NULL
    UNION
    -- Include registered sales on all mapped episodes. Historical links or reassignments
    -- that disagree with each other are a conflict, not a reason to pick the latest sale.
    SELECT links.customer_id
    FROM contact c
    JOIN public.whatsapp_contact_conversations e USING (contact_id)
    JOIN public.whatsapp_lead_links l USING (conversation_id)
    JOIN public.oportunidades o ON o.id = l.opportunity_id
    CROSS JOIN LATERAL (VALUES (l.customer_id), (o.cliente_id)) AS links(customer_id)
    WHERE links.customer_id IS NOT NULL
  ), identity AS (
    SELECT count(*) AS matches FROM candidates
  )
  SELECT CASE matches
    WHEN 0 THEN '{"error":"customer_not_linked"}'::jsonb
    WHEN 1 THEN jsonb_build_object('quotes', (
      SELECT coalesce(jsonb_agg(jsonb_build_object(
        'quote_ref', q.id,
        'label', 'Cotización ' || CASE
          WHEN q.numero_cotizacion ~ '^COT-([0-9]{4}|[0-9]{4}-[0-9]{3,4}-v[0-9]{1,10})$' THEN q.numero_cotizacion
          ELSE q.id::text
        END,
        'status', q.estado
      ) ORDER BY q.numero_cotizacion), '[]'::jsonb)
      FROM public.cotizaciones q
      WHERE q.cliente_id = (SELECT customer_id FROM candidates LIMIT 1)
        AND q.estado IN ('borrador', 'enviada')
    ))
    ELSE '{"error":"ambiguous_customer"}'::jsonb
  END FROM identity;
$$;

COMMIT;
