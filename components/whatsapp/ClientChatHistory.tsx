'use client';

import { useState, type ReactNode } from 'react';
import type { createClient } from '../../lib/supabase/client';
import { clientContactLabel, servingLabel, type ClientContact } from '../../lib/whatsapp/client-chat';
import { ContactHistoryTimeline } from './ContactHistoryTimeline';
import { OpportunityChatPanel } from './OpportunityChatPanel';

/** The client's WhatsApp history, read-only, for a sale the chat does not serve. */
export function ClientChatHistory({ supabase, opportunityId, opportunityCode, contacts, action }: {
  supabase: ReturnType<typeof createClient>;
  opportunityId: string;
  opportunityCode?: string | null;
  contacts: ClientContact[];
  /** Optional control for the selected contact (e.g. linking this sale to the chat). */
  action?: (contact: ClientContact) => ReactNode;
}) {
  const [selected, setSelected] = useState(contacts[0]?.contact_id);
  const contact = contacts.find(item => item.contact_id === selected) ?? contacts[0];
  if (!contact) return null;
  return <OpportunityChatPanel contactName={clientContactLabel(contact)} opportunityCode={opportunityCode}>
    <div className="flex flex-wrap items-center gap-2 border-b border-line-subtle px-3 py-2 text-xs text-ink-muted">
      {contacts.length > 1 && <label className="flex items-center gap-1.5">
        <span>Contacto</span>
        <select className="hg-field h-8 py-0 text-xs" value={contact.contact_id} onChange={event => setSelected(event.target.value)}>
          {contacts.map(item => <option key={item.contact_id} value={item.contact_id}>{clientContactLabel(item)}{item.phone && item.name ? ` · ${item.phone}` : ''}</option>)}
        </select>
      </label>}
      <p role="status" className="min-w-0 flex-1">{servingLabel(contact, opportunityId)} Historial del cliente, solo lectura.</p>
      {action?.(contact)}
    </div>
    <ContactHistoryTimeline key={contact.contact_id} supabase={supabase} contactId={contact.contact_id} pending={[]} />
  </OpportunityChatPanel>;
}
