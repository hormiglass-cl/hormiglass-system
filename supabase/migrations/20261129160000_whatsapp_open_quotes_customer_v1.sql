BEGIN;

-- Empty by default. Only a database maintainer can register an explicitly approved, customer-visible literal.
CREATE TABLE public.whatsapp_customer_quote_labels (
  product_id uuid PRIMARY KEY REFERENCES public.catalogo_productos(id) ON DELETE CASCADE,
  label text NOT NULL CHECK (
    char_length(label) BETWEEN 1 AND 80
    AND label COLLATE "C" ~ '^[A-Za-zÁÉÍÓÚÜÑáéíóúüñ]+( [A-Za-zÁÉÍÓÚÜÑáéíóúüñ]+)*$'
  )
);
ALTER TABLE public.whatsapp_customer_quote_labels ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.whatsapp_customer_quote_labels FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT ON TABLE public.whatsapp_customer_quote_labels TO service_role;

CREATE FUNCTION public.whatsapp_open_quotes_customer_v1(p_contact_id text) RETURNS jsonb
LANGUAGE sql STABLE SECURITY INVOKER SET search_path = pg_catalog, pg_temp AS $$
  -- Reuse the same contact resolution and quote ordering without exposing any legacy labels.
  WITH lookup AS MATERIALIZED (
    SELECT public.whatsapp_open_quotes(p_contact_id) AS result
  ), approved AS (
    SELECT entry.position, q.id, entry.row ->> 'status' AS status, q.created_at, description.label
    FROM lookup
    CROSS JOIN LATERAL jsonb_array_elements(result -> 'quotes') WITH ORDINALITY AS entry(row, position)
    JOIN public.cotizaciones q ON q.id = (entry.row ->> 'quote_ref')::uuid
    LEFT JOIN LATERAL (
      SELECT MIN(a.label) AS label
      FROM public.cotizacion_items i
      LEFT JOIN public.catalogo_productos p ON p.id = i.producto_catalogo_id
        AND p.activo AND p.categoria IN ('producto', 'servicio')
      LEFT JOIN public.whatsapp_customer_quote_labels a ON a.product_id = p.id
      WHERE i.cotizacion_id = q.id
      HAVING COUNT(a.label) = COUNT(*) AND COUNT(DISTINCT a.product_id) = 1
    ) description ON true
  ), counted AS (
    SELECT *, COUNT(*) OVER (PARTITION BY label COLLATE "C") AS occurrences FROM approved
  )
  SELECT CASE WHEN result ? 'error' THEN result ELSE jsonb_build_object('quotes', (
    SELECT COALESCE(jsonb_agg(jsonb_build_object(
      'quote_ref', id,
      'label', CASE WHEN occurrences > 1 THEN label || ' · ' || to_char(created_at AT TIME ZONE 'America/Santiago', 'DD/MM/YYYY') ELSE label END,
      'status', status
    ) ORDER BY position), '[]'::jsonb) FROM counted
  )) END FROM lookup;
$$;

REVOKE ALL ON FUNCTION public.whatsapp_open_quotes_customer_v1(text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.whatsapp_open_quotes_customer_v1(text) TO service_role;

COMMIT;
