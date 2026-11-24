'use client';

import { useState, type ReactNode } from 'react';
import type { createClient } from '../../lib/supabase/client';
import type { WhatsAppHistoryRecord } from '../../lib/whatsapp/history';
import { ChatComposer } from './ChatComposer';
import { ChatOwnershipSection } from './ChatOwnershipControl';
import { WhatsAppHistorySection } from './WhatsAppHistory';

/** Real inbox variant. Ventas retains its own opportunity panel. Key it by opportunity ID. */
export function LinkedOpportunityChat({ supabase, opportunityId, contactName, sellerName, header }: {
  supabase: ReturnType<typeof createClient>;
  opportunityId: string;
  contactName: string;
  sellerName?: string | null;
  header: ReactNode;
}) {
  const [sent, setSent] = useState<WhatsAppHistoryRecord[]>([]);
  return <section aria-label={`Chat de WhatsApp · ${contactName}`} className="@container flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden bg-surface text-sm text-ink">
    {header}
    <ChatOwnershipSection supabase={supabase} opportunityId={opportunityId}
      fallback={<p className="p-4 text-sm text-ink-muted">Esta oportunidad ya no tiene un chat de WhatsApp vinculado.</p>}
      renderContent={control => <>
        {control}
        <WhatsAppHistorySection supabase={supabase} opportunityId={opportunityId} pending={sent} />
        <ChatComposer opportunityId={opportunityId} sellerName={sellerName} onSent={(message) => setSent((current) => [...current, message])} />
      </>} />
  </section>;
}
