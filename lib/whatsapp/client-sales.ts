import type { createClient } from '../supabase/client';

/** One sale of the WhatsApp contact's client, as listed on the inbox client card. */
export type ClientSale = { opportunity_id: string; code: string; title: string; stage: string | null; lost: boolean; serving: boolean };
export type ClientSales = { customerId: string | null; sales: ClientSale[] };

/** Parses `whatsapp_contact_client_opportunities`; null when the read is missing or malformed. */
export function parseClientSales(data: unknown): ClientSales | null {
  const row = data && typeof data === 'object' ? data as Record<string, unknown> : null;
  if (!row || !Array.isArray(row.opportunities)) return null;
  const customerId = typeof row.customer_id === 'string' ? row.customer_id : null;
  const sales: ClientSale[] = [];
  for (const item of row.opportunities as unknown[]) {
    const sale = item && typeof item === 'object' ? item as Record<string, unknown> : null;
    if (!sale || typeof sale.opportunity_id !== 'string' || typeof sale.code !== 'string' || typeof sale.title !== 'string') return null;
    sales.push({ opportunity_id: sale.opportunity_id, code: sale.code, title: sale.title,
      stage: typeof sale.stage === 'string' ? sale.stage : null, lost: sale.lost === true, serving: sale.serving === true });
  }
  return { customerId, sales };
}

export async function readClientSales(supabase: ReturnType<typeof createClient>, contactId: string) {
  try {
    const { data, error } = await supabase.rpc('whatsapp_contact_client_opportunities', { p_contact_id: contactId });
    return error ? null : parseClientSales(data);
  } catch {
    return null;
  }
}

export type NewSaleInput = {
  title: string; customerId: string; sellerId: string | null; saleType: string; modality: 'solo_material' | 'instalacion';
  dueDate: string | null; origin: string | null; today?: string;
};

/** The row «Nueva oportunidad» inserts in Ventas; also used to create a sale from the inbox client card. */
export function newSaleRow(input: NewSaleInput) {
  return {
    codigo: `OP-2026-${Math.floor(1000 + Math.random() * 9000)}`,
    titulo: input.title,
    cliente_id: input.customerId,
    tipo_venta: input.saleType || 'Instalación',
    origen: input.origin,
    modalidad_requerimiento: input.modality,
    estado_pipeline: 'nueva' as const,
    fecha_inicio: input.today ?? new Date().toISOString().split('T')[0],
    fecha_limite: input.dueDate || null,
    monto_abonado: 0,
    asignado_a: input.sellerId,
    productos: [],
  };
}
