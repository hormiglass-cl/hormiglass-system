'use client';

import { useState, type ReactNode } from 'react';
import type { createClient } from '../../lib/supabase/client';
import type { ChatKey } from '../../lib/whatsapp/conversations';
import type { WhatsAppHistoryRecord } from '../../lib/whatsapp/history';
import { ChatComposer } from './ChatComposer';
import { ChatOwnershipSection } from './ChatOwnershipControl';
import { WhatsAppHistorySection } from './WhatsAppHistory';

/**
 * Real inbox variant. Ventas retains its own opportunity panel. Keyed by the linked opportunity or,
 * for a handed-off conversation without one, by its conversation ID; key the element by that identity.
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
    <ChatOwnershipSection supabase={supabase} {...chatKey} handoffControls onCommand={onCommand}
      fallback={<p className="p-4 text-sm text-ink-muted">{chatKey.opportunityId ? 'Esta oportunidad ya no tiene un chat de WhatsApp vinculado.' : 'Esta conversación ya no tiene una derivación abierta.'}</p>}
      renderContent={control => <>
        {control}
        <WhatsAppHistorySection supabase={supabase} {...chatKey} pending={sent} />
        <ChatComposer {...chatKey} sellerName={sellerName} onSent={(message) => setSent((current) => [...current, message])} />
      </>} />
  </section>;
}
