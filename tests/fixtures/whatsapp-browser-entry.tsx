import React, { useState } from 'react';
import { OpportunityActivity } from '../../components/whatsapp/OpportunityActivity';
import type { createClient } from '../../lib/supabase/client';

let failed = true;
let linked = true;
const client = { rpc: async (name: string) => name === 'whatsapp_chat_state'
  ? { data: linked ? { owner: 'bot', can_take: true, can_release: false, last_command: null } : null, error: failed ? {} : null }
  : { data: linked ? Array.from({ length: 30 }, (_, index) => ({ message_id: `real-${index}`, direction: 'inbound', sender: 'customer', text: `Mensaje real de prueba ${index}`, sent_at: '2026-11-18T10:00:00Z', seller_name: null, crm_seller_id: null })) : null, error: null }
} as unknown as ReturnType<typeof createClient>;

export function RealOpportunityHarness() {
  const [width, setWidth] = useState(640);
  return <section id="real-opportunity" style={{ width, maxWidth: '100%', height: 480, display: 'flex', flexDirection: 'column' }}>
    <div><button onClick={() => setWidth(width === 640 ? 320 : 640)}>Resize real chat</button>
      <button onClick={() => { failed = !failed; window.dispatchEvent(new Event('focus')); }}>Toggle ownership error</button>
      <button onClick={() => { linked = false; failed = false; window.dispatchEvent(new Event('focus')); }}>Unlink fixture</button></div>
    <OpportunityActivity opportunityId="isolated-real" contactName="Cliente Real de Prueba" opportunityCode="OP-4242" supabase={client} onClose={() => {}}>
      <p>Actividad real de prueba</p>
    </OpportunityActivity>
  </section>;
}

// A sale the client's chat does not serve: the contact-keyed chat (take/release + composer) with the client's name.
const clientChat = { rpc: async (name: string) => ({ error: null, data: ({
  whatsapp_chat_state: null,
  whatsapp_opportunity_chat_target: null,
  whatsapp_opportunity_client_contacts: { contacts: [{ contact_id: 'wa-client', name: null, phone: '+56900000001', linked: false, serving: { opportunity_id: 'served', codigo: 'OP-1001' } }] },
  whatsapp_contact_inbox_chat_state: { owner: 'bot', can_take: true, can_release: false, last_command: null },
  whatsapp_contact_history: [],
} as Record<string, unknown>)[name] ?? null }) } as unknown as ReturnType<typeof createClient>;

export function ClientChatHarness() {
  return <section id="client-chat" style={{ width: 640, maxWidth: '100%', height: 480, display: 'flex', flexDirection: 'column' }}>
    <OpportunityActivity opportunityId="unserved" contactName="Cliente de la Ficha" opportunityCode="OP-1002" supabase={clientChat} onClose={() => {}}>
      <p>Actividad de otra venta</p>
    </OpportunityActivity>
  </section>;
}
