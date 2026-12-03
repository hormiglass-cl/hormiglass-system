'use client';

import { useState, type ReactNode } from 'react';
import type { createClient } from '../../lib/supabase/client';
import type { WhatsAppHistoryRecord } from '../../lib/whatsapp/history';
import { clientContactLabel, servingLabel, type ClientContact } from '../../lib/whatsapp/client-chat';
import { ChatComposer } from './ChatComposer';
import { ChatOwnershipSection } from './ChatOwnershipControl';
import { ContactHistoryTimeline } from './ContactHistoryTimeline';
import { OpportunityChatPanel } from './OpportunityChatPanel';

/**
 * The client's WhatsApp chat on a sale the chat does not serve: the same contact-keyed chat as the
 * inbox (full history, take/release, composer), plus which sale the chat currently serves.
 */
export function ClientChatHistory({ supabase, opportunityId, opportunityCode, contacts, clientName, sellerName, action }: {
  supabase: ReturnType<typeof createClient>;
  opportunityId: string;
  opportunityCode?: string | null;
  contacts: ClientContact[];
  /** The client's name on its record; preferred over the WhatsApp profile name or phone. */
  clientName?: string | null;
  sellerName?: string | null;
  /** Optional control for the selected contact (e.g. linking this sale to the chat). */
  action?: (contact: ClientContact) => ReactNode;
}) {
  const [selected, setSelected] = useState(contacts[0]?.contact_id);
  const [sent, setSent] = useState<Record<string, WhatsAppHistoryRecord[]>>({});
  const contact = contacts.find(item => item.contact_id === selected) ?? contacts[0];
  if (!contact) return null;
  const id = contact.contact_id;
  return <OpportunityChatPanel contactName={clientName?.trim() || clientContactLabel(contact)} opportunityCode={opportunityCode}>
    <div className="flex flex-wrap items-center gap-2 border-b border-line-subtle px-3 py-2 text-xs text-ink-muted">
      {contacts.length > 1 && <label className="flex items-center gap-1.5">
        <span>Contacto</span>
        <select className="hg-field h-8 py-0 text-xs" value={id} onChange={event => setSelected(event.target.value)}>
          {contacts.map(item => <option key={item.contact_id} value={item.contact_id}>{clientContactLabel(item)}{item.phone && item.name ? ` · ${item.phone}` : ''}</option>)}
        </select>
      </label>}
      <p role="status" className="min-w-0 flex-1">{servingLabel(contact, opportunityId)}</p>
      {action?.(contact)}
    </div>
    <ChatOwnershipSection key={id} supabase={supabase} contactId={id}
      fallback={<p className="p-4 text-sm text-ink-muted">No se encontró el chat de este contacto.</p>}
      renderContent={control => <>
        {control}
        <ContactHistoryTimeline supabase={supabase} contactId={id} pending={sent[id] ?? []} />
        <ChatComposer key={id} contactId={id} sellerName={sellerName}
          onSent={message => setSent(current => ({ ...current, [id]: [...(current[id] ?? []), message] }))} />
      </>} />
  </OpportunityChatPanel>;
}
