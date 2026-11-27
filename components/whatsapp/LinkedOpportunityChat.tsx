'use client';

import { useState, type ReactNode } from 'react';
import type { createClient } from '../../lib/supabase/client';
import type { ChatKey } from '../../lib/whatsapp/conversations';
import type { WhatsAppHistoryRecord } from '../../lib/whatsapp/history';
import { ChatComposer } from './ChatComposer';
import { ChatOwnershipSection } from './ChatOwnershipControl';
import { WhatsAppHistorySection } from './WhatsAppHistory';
import { ContactHistoryTimeline } from './ContactHistoryTimeline';

/**
 * Real inbox chat. Key the element by its read/write identity to isolate drafts and pending echoes.
 * Ventas retains its own opportunity panel; mapped contacts never use the legacy handoff control.
 */
export function LinkedOpportunityChat({ supabase, chatKey, contactName, sellerName, header, onCommand }: {
  supabase: ReturnType<typeof createClient>;
  chatKey: ChatKey;
  contactName: string;
  sellerName?: string | null;
  header: ReactNode;
  /** Called after a take/release or handoff command was answered (1.2d: the list re-reads the handoff). */
  onCommand?: () => void;
}) {
  const [sent, setSent] = useState<WhatsAppHistoryRecord[]>([]);
  return <section aria-label={`Chat de WhatsApp · ${contactName}`} className="@container flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden bg-surface text-sm text-ink">
    {header}
    <ChatOwnershipSection supabase={supabase} {...chatKey} handoffControls={chatKey.contactId === undefined} onCommand={onCommand}
      fallback={<p className="p-4 text-sm text-ink-muted">{chatKey.contactId !== undefined ? 'No se encontró el chat de este contacto.' : chatKey.opportunityId ? 'Esta oportunidad ya no tiene un chat de WhatsApp vinculado.' : 'Esta conversación ya no tiene una derivación abierta.'}</p>}
      renderContent={control => <>
        {control}
        {chatKey.contactId !== undefined
          ? <ContactHistoryTimeline supabase={supabase} contactId={chatKey.contactId} pending={sent} />
          : <WhatsAppHistorySection supabase={supabase} {...chatKey} pending={sent} />}
        <ChatComposer {...chatKey} sellerName={sellerName} onSent={(message) => setSent((current) => [...current, message])} />
      </>} />
  </section>;
}
