-- The bot's open quotes follow the sale: a quote whose opportunity is lost, or already past the
-- commercial stages (Venta Aprobada and production/reventa), is no longer listed, even when the
-- quote itself was never moved out of 'borrador'/'enviada'. Quotes without a sale keep the previous
-- rule. Same response shape; stored quotes are not changed.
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
      LEFT JOIN public.oportunidades sale ON sale.id = q.oportunidad_id
      WHERE q.cliente_id = (SELECT customer_id FROM candidates LIMIT 1)
        AND q.estado IN ('borrador', 'enviada')
        -- A quote of a sale that is lost or past the commercial stages is no longer open for the bot.
        AND (q.oportunidad_id IS NULL OR (sale.perdida_at IS NULL
          AND coalesce(sale.estado_pipeline::text, 'nueva') IN ('nueva', 'pagada', 'programada')))
    ))
    ELSE '{"error":"ambiguous_customer"}'::jsonb
  END FROM identity;
$$;

COMMIT;
