import { createRoot } from 'react-dom/client';
import { RealConversations } from '../../components/whatsapp/RealConversations';
import type { ConversationSummary } from '../../lib/whatsapp/conversations';

const conversations: ConversationSummary[] = [
  {
    opportunity_id: 'test-1', code: 'OP-101', title: 'Proyecto Norte', contact_name: 'Ana Ejemplo',
    phone: '+56 9 0000 0101', assigned_name: 'Equipo Norte', lost: false, owner: 'bot', holder_name: null,
    last_message: { text: '¿En qué te ayudo?', sender: 'bot', direction: 'outbound', sent_at: '2026-11-18T10:00:00Z' },
  },
  {
    opportunity_id: 'test-2', code: 'OP-202', title: 'Proyecto Sur', contact_name: 'Bruno Ejemplo',
    phone: null, assigned_name: null, lost: true, owner: 'human', holder_name: 'Eva Ejemplo', last_message: null,
  },
];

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
  conversations, failList: false, demoOpened: false, role: 'user',
  leadPanels, leadReads: [] as string[], holdLead: null as string | null,
  releaseLead: null as (() => void) | null,
};
Object.assign(window, { inboxFixture: fixture });

export const createClient = () => ({
  async rpc(name: string, args?: { p_opportunity_id: string }) {
    const row = fixture.conversations.find(item => item.opportunity_id === args?.p_opportunity_id);
    switch (name) {
      case 'whatsapp_conversations': return { data: fixture.failList ? null : fixture.conversations, error: fixture.failList ? {} : null };
      case 'whatsapp_chat_state': return { data: row && { owner: row.owner, holder_name: row.holder_name, can_take: false, can_release: row.owner === 'human', last_command: null }, error: null };
      case 'whatsapp_opportunity_messages': return { data: [{ message_id: 'fixture-message', direction: 'inbound', sender: 'customer', text: `Mensaje de ${row?.contact_name}`, sent_at: '2026-11-18T10:00:00Z', crm_seller_id: null, seller_name: null }], error: null };
      case 'whatsapp_lead_panel': {
        if (!row) throw new Error('Lead read must target a listed opportunity');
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
  channel() { return { on() { return this; }, subscribe() { return this; } }; },
  removeChannel() {},
});

export const useAuth = () => ({
  currentUser: { nombre: 'Vendedora de prueba', rol: fixture.role, activo: true },
  hasPermission: (roles: string[]) => fixture.role === 'admin' || roles.includes(fixture.role),
});

createRoot(document.getElementById('inbox')!).render(<RealConversations onDemo={() => { fixture.demoOpened = true; }} />);
