import { useEffect, useId, useState } from 'react';
import type { createClient } from '../../lib/supabase/client';

function fields(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {};
}

function capturedRows(value: unknown) {
  const record = fields(value);
  const site = fields(record.site);
  const summary = fields(record.ai_summary);
  const document = record.tax_document;
  const rows: [string, unknown][] = [
    ['Requerimiento', record.requirement],
    ['Servicio', record.service],
    ['Uso', record.use_case],
    ['Documento tributario', document === 'boleta' ? 'Boleta' : document === 'factura' ? 'Factura' : document],
    ['Orden de compra', record.purchase_order],
    ['Fecha deseada', record.desired_date],
    ['Terreno', site.terrain],
    ['Acceso de camión', site.truck_access],
    ['Retiro de escombros', site.debris_removal],
    ['Restricciones de acceso', site.access_restrictions],
    ['Resumen ejecutivo', summary.executive_summary],
    ['Próxima acción sugerida', summary.next_best_action],
  ];
  return rows.flatMap(([label, raw]) => {
    const text = typeof raw === 'boolean' ? (raw ? 'Sí' : 'No') : typeof raw === 'string' ? raw.trim() : '';
    return text ? [{ label, text }] : [];
  });
}

type ReadResult = { rows: ReturnType<typeof capturedRows> } | 'error' | null;

/** Key by opportunity ID so a new card never renders the previous read while loading. */
export function RealConversationCapturedLead({ supabase, opportunityId }: {
  supabase: ReturnType<typeof createClient>;
  opportunityId: string;
}) {
  const titleId = useId();
  const [result, setResult] = useState<ReadResult>(null);

  useEffect(() => {
    let active = true;
    void (async () => {
      try {
        const { data, error } = await supabase.rpc('whatsapp_lead_panel', { p_opportunity_id: opportunityId });
        if (active) setResult(error ? 'error' : { rows: capturedRows(fields(data).record) });
      } catch {
        if (active) setResult('error');
      }
    })();
    return () => { active = false; };
  }, [supabase, opportunityId]);

  return <section aria-labelledby={titleId} className="space-y-2 px-4 pb-4">
    <h3 id={titleId} className="t-section">El asistente capturó</h3>
    {result === null ? <p role="status" className="t-caption">Cargando datos capturados…</p>
      : result === 'error' ? <p role="alert" className="text-sm text-danger">No se pudieron cargar los datos capturados. Vuelve a abrir la ficha para reintentar.</p>
      : result.rows.length === 0 ? <p className="t-caption">No hay datos capturados para esta oportunidad.</p>
      : <dl className="space-y-2.5">
        {result.rows.map(({ label, text }) => <div key={label}>
          <dt className="t-caption">{label}</dt>
          <dd className="whitespace-pre-wrap">{text}</dd>
        </div>)}
      </dl>}
  </section>;
}
