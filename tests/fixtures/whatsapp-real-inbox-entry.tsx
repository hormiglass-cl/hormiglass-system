import { createRoot } from 'react-dom/client';
import { RealConversations } from '../../components/whatsapp/RealConversations';
import type { ConversationSummary } from '../../lib/whatsapp/conversations';

const conversations: ConversationSummary[] = [
  {
    opportunity_id: 'test-1', conversation_id: 'wa-ana', code: 'OP-101', title: 'Proyecto Norte', contact_name: 'Ana Ejemplo',
    phone: '+56 9 0000 0101', assigned_name: 'Equipo Norte', lost: false, owner: 'bot', holder_name: null,
    last_message: { text: '¿En qué te ayudo?', sender: 'bot', direction: 'outbound', sent_at: '2026-11-18T10:00:00Z' }, handoff: null,
  },
  {
    opportunity_id: 'test-2', conversation_id: 'wa-bruno', code: 'OP-202', title: 'Proyecto Sur', contact_name: 'Bruno Ejemplo',
    phone: null, assigned_name: null, lost: true, owner: 'human', holder_name: 'Eva Ejemplo', last_message: null, handoff: null,
  },
];
// 1.2d: a handed-off conversation without an opportunity, keyed by its conversation ID. Tests list it on demand.
const handoff: ConversationSummary = {
  opportunity_id: null, conversation_id: 'wa-carla', code: null, title: null, contact_name: 'Carla Derivada',
  phone: '+56920000001', assigned_name: 'Vendedora de prueba', lost: false, owner: 'bot', holder_name: null,
  last_message: { text: 'Quiero hablar con alguien', sender: 'customer', direction: 'inbound', sent_at: '2026-11-17T10:00:00Z' },
  handoff: { handoff_id: 'wa-carla-h', state: 'notified' },
};

// 1.2d: an opportunity whose conversation has an open handoff; tests list it on demand.
const linkedHandoff: ConversationSummary = {
  opportunity_id: 'test-3', conversation_id: 'wa-diego', code: 'OP-303', title: 'Proyecto Este', contact_name: 'Diego Vinculado',
  phone: '+56920000003', assigned_name: 'Vendedora de prueba', lost: false, owner: 'bot', holder_name: null,
  last_message: { text: 'Necesito ayuda', sender: 'customer', direction: 'inbound', sent_at: '2026-11-16T10:00:00Z' },
  handoff: { handoff_id: 'wa-diego-h', state: 'notified' },
};

type LeadRead = { data: unknown; error: { message: string } | null };
const leadPanels: Record<string, LeadRead> = {
  'test-1': {
    data: {
      lead_id: 'fixture-lead', revision: 2, can_resolve: true,
      record: {
        requirement: 'Radier para bodega', service: 'Suministro de hormigón', desired_date: null,
        site: { truck_access: false }, ai_summary: { executive_summary: 'Revisar acceso por portón lateral' },
      },
      corrections: [{ entity: 'opportunity', field: 'titulo', before: 'Título anterior', after: 'Corrección pendiente', revision: 2, updated_at: '2026-11-18T10:00:00Z' }],
    },
    error: null,
  },
};
export const fixture = {
  conversations, handoff, linkedHandoff, failList: false, demoOpened: false, role: 'user',
  leadPanels, leadReads: [] as string[], reads: [] as string[], holdLead: null as string | null,
  releaseLead: null as (() => void) | null,
  contactRows: [] as Record<string, unknown>[], contactHistory: {} as Record<string, unknown>,
  contactChat: { owner: 'bot', holder_name: null as string | null, can_take: true, can_release: false, last_command: null },
  /** `whatsapp_contact_client_opportunities` by contact; a missing entry reads as unavailable (null). */
  clientSales: {} as Record<string, unknown>,
  inserts: [] as { table: string; rows: unknown }[],
};
Object.assign(window, { inboxFixture: fixture });

export const createClient = () => ({
  async rpc(name: string, args?: { p_opportunity_id?: string; p_conversation_id?: string; p_contact_id?: string }) {
    const contexts = fixture.contactRows.flatMap(contact => (contact.contexts as ConversationSummary[] | undefined) ?? []);
    const row = [...fixture.conversations, ...contexts].find(item => args?.p_opportunity_id
      ? item.opportunity_id === args.p_opportunity_id
      : !item.opportunity_id && item.conversation_id === args?.p_conversation_id);
    const pair = args?.p_opportunity_id && args?.p_conversation_id;
    fixture.reads.push(`${name}:${args?.p_opportunity_id ?? args?.p_conversation_id ?? args?.p_contact_id ?? ''}${pair ? `:${pair}` : ''}`);
    switch (name) {
      case 'whatsapp_conversations': return { data: fixture.failList ? null : [...fixture.conversations], error: fixture.failList ? {} : null };
      case 'whatsapp_contact_inbox': return { data: fixture.failList ? null : [...fixture.contactRows, ...fixture.conversations.map(legacy => ({ kind: 'legacy', legacy }))], error: fixture.failList ? {} : null };
      case 'whatsapp_contact_history': return { data: fixture.contactHistory[args!.p_contact_id!] ?? null, error: null };
      case 'whatsapp_contact_inbox_chat_state': return { data: fixture.contactChat, error: null };
      case 'whatsapp_contact_client_opportunities': return { data: fixture.clientSales[args!.p_contact_id!] ?? null, error: null };
      case 'whatsapp_conversation_chat_state': return { data: row && { owner: row.owner, holder_name: row.holder_name, can_take: true, can_release: false, last_command: null, handoff: row.handoff, can_manage_handoff: true }, error: null };
      case 'whatsapp_episode_handoff_state': {
        const handoff = fixture.contactRows.flatMap(contact => (contact.handoffs as (NonNullable<ConversationSummary['handoff']> & {
          opportunity_id: string | null; conversation_id: string;
        })[] | undefined) ?? []).find(item => pair && item.opportunity_id === args?.p_opportunity_id && item.conversation_id === pair);
        return { data: { can_manage_handoff: Boolean(handoff), handoff: handoff && { handoff_id: handoff.handoff_id, state: handoff.state } }, error: null };
      }
      case 'whatsapp_chat_state': return { data: row && { owner: row.owner, holder_name: row.holder_name, can_take: false, can_release: row.owner === 'human', last_command: null, handoff: row.handoff, can_manage_handoff: Boolean(row.handoff) }, error: null };
      case 'whatsapp_conversation_messages':
      case 'whatsapp_opportunity_messages': return { data: [{ message_id: 'fixture-message', direction: 'inbound', sender: 'customer', text: `Mensaje de ${row?.contact_name}`, sent_at: '2026-11-18T10:00:00Z', crm_seller_id: null, seller_name: null }], error: null };
      case 'whatsapp_lead_panel': {
        if (!row?.opportunity_id) throw new Error('Lead read must target a listed opportunity');
        fixture.leadReads.push(row.opportunity_id);
        const response = fixture.leadPanels[row.opportunity_id] ?? { data: null, error: null };
        if (row.opportunity_id === fixture.holdLead) {
          await new Promise<void>(resolve => { fixture.releaseLead = resolve; });
        }
        return response;
      }
      default: throw new Error(`Unexpected RPC: ${name}`);
    }
  },
  from(table: string) {
    if (table === 'oportunidades') return { insert: async (rows: unknown) => { fixture.inserts.push({ table, rows }); return { data: null, error: null }; } };
    if (table !== 'ajustes_sistema') throw new Error(`Unexpected table: ${table}`);
    return { select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: null, error: null }) }) }) };
  },
  channel() { return { on() { return this; }, subscribe() { return this; } }; },
  removeChannel() {},
});

export const useAuth = () => ({
  currentUser: { nombre: 'Vendedora de prueba', rol: fixture.role, activo: true },
  hasPermission: (roles: string[]) => fixture.role === 'admin' || roles.includes(fixture.role),
});

// A `#conversacion=<id>` hash stands in for the page's `?conversacion=` search parameter.
const requested = new URLSearchParams(location.hash.slice(1)).get('conversacion');
createRoot(document.getElementById('inbox')!).render(<RealConversations onDemo={() => { fixture.demoOpened = true; }} requested={requested} />);
