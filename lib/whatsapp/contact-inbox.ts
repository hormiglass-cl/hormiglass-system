import { filterConversations, type ConversationFilter, type ConversationSummary, type HandoffSummary } from './conversations';

export type ContactCase = HandoffSummary & { conversation_id: string; opportunity_id: string | null };
export type InboxContact = Pick<ConversationSummary, 'contact_name' | 'phone' | 'owner' | 'holder_name' | 'last_message'> & {
  kind: 'contact';
  contact_id: string;
  state: string | null;
  stage: string | null;
  progress: number | null;
  last_inbound_at: string | null;
  episode_ids: string[];
  contexts: ConversationSummary[];
  handoffs: ContactCase[];
  context: { conversation_id: string; opportunity_id: string | null } | null;
  opportunity_link?: { can_create: boolean };
  /** Customer messages since the last outbound reply; cleared only by a reply. */
  unanswered?: number;
};

export type InboxRow = InboxContact | { kind: 'legacy'; legacy: ConversationSummary };

export function inboxKey(row: InboxRow) {
  return row.kind === 'contact' ? `contact:${row.contact_id}` : `legacy:${row.legacy.conversation_id}`;
}

export function matchesEpisode(row: InboxRow, episode: string) {
  return row.kind === 'contact' ? row.episode_ids.includes(episode) : row.legacy.conversation_id === episode;
}

export function singleContext(row: InboxRow) {
  if (row.kind === 'legacy') return row.legacy;
  return row.context ? row.contexts.find(item => row.context?.conversation_id === item.conversation_id && row.context.opportunity_id === item.opportunity_id) : undefined;
}

export function filterInbox(rows: InboxRow[], query: string, filter: ConversationFilter) {
  const term = query.trim().toLocaleLowerCase('es');
  return rows.filter(row => {
    if (row.kind === 'legacy') return filterConversations([row.legacy], query, filter).length > 0;
    if (filter !== 'all' && (row.owner === 'human') !== (filter === 'seller')) return false;
    const fields = [row.contact_name, row.phone, ...row.contexts.flatMap(item => [item.code, item.title])];
    return !term || fields.join(' ').toLocaleLowerCase('es').includes(term);
  });
}

const states = new Map(Object.entries({
  ready_to_quote: 'Listo para cotizar', handed_off: 'Derivado a una persona',
  seller_held: 'En atención por un vendedor', qualifying: 'En calificación', idle: 'Inactivo',
}));
const stages = new Map(Object.entries({
  line_items: 'Productos solicitados', product: 'Producto', variant: 'Variante', quantity: 'Cantidad',
  measurements: 'Medidas', service: 'Servicio', service_scope: 'Alcance del servicio',
  fulfillment: 'Entrega o retiro', modality: 'Modalidad', commune: 'Comuna', address: 'Dirección',
  access_restrictions: 'Restricciones de acceso', reception_contact: 'Contacto de recepción',
  truck_access: 'Acceso de camión', terrain: 'Terreno', debris_removal: 'Retiro de escombros',
  use_case: 'Uso', urgency: 'Urgencia', desired_date: 'Fecha deseada', customer_type: 'Tipo de cliente',
  company: 'Empresa', company_rut: 'RUT de la empresa', contact_name: 'Nombre del contacto',
  contact_role: 'Cargo del contacto', email: 'Correo electrónico', purchase_order: 'Orden de compra',
  invoice_required: 'Requiere factura', name: 'Nombre', issue_description: 'Descripción del problema',
  payment_amount: 'Monto del pago', payment_method: 'Medio de pago', quote_number: 'Número de cotización',
  final_confirmation: 'Confirmación final', technical_sheet_offer: 'Oferta de ficha técnica',
  previous_context_choice: 'Elección de contexto anterior', measurement_visit_address: 'Dirección de visita de medición',
}));

export const contactStateLabel = (id: string) => states.get(id) ?? id;
export const contactStageLabel = (id: string) => stages.get(id) ?? id;

/** The row's unanswered customer messages, and whether they are urgent (a seller holds the chat). */
export function unansweredState(row: InboxRow): { count: number; urgent: boolean } {
  const count = row.kind === 'contact' && Number.isInteger(row.unanswered) && (row.unanswered as number) > 0 ? row.unanswered as number : 0;
  return { count, urgent: count > 0 && row.kind === 'contact' && row.owner === 'human' };
}
