import Link from 'next/link';
import { ArrowUpRight, Receipt } from 'lucide-react';
import type { createClient } from '../../lib/supabase/client';
import type { ConversationSummary } from '../../lib/whatsapp/conversations';
import { LinkNoticeStatus } from './CreateContactOpportunityDialog';
import { RealConversationCapturedLead } from './RealConversationCapturedLead';

export const cardActionClass = 'flex min-h-11 items-center justify-center gap-1.5 rounded-control border px-3 py-2 text-center font-semibold transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent';
type Supabase = ReturnType<typeof createClient>;

export function OpportunityDetails({ conversation, supabase, canQuote, canRetry, onRefresh }: {
  conversation: ConversationSummary; supabase: Supabase; canQuote: boolean; canRetry: boolean; onRefresh: () => void;
}) {
  const id = conversation.opportunity_id;
  if (!id) return null;
  const href = `/ventas?oportunidad=${encodeURIComponent(id)}`;
  const notice = conversation.opportunity_link?.notice;
  return <>
    {canRetry && notice && <LinkNoticeStatus key={`notice:${id}`} opportunityId={id} notice={notice} onRefresh={onRefresh} />}
    <div className="mx-4 mb-4 grid gap-2">
      <Link href={href} prefetch={false} className={`${cardActionClass} border-accent-line bg-accent-soft text-accent-ink hover:bg-accent-line`}>
        Abrir oportunidad <ArrowUpRight size={16} aria-hidden />
      </Link>
      {canQuote && <Link href={`${href}&tab=cotizaciones`} prefetch={false} className={`${cardActionClass} border-line text-ink hover:bg-surface-muted`}>
        <Receipt size={16} aria-hidden /> Cotizar
      </Link>}
    </div>
    <RealConversationCapturedLead key={id} supabase={supabase} opportunityId={id} />
  </>;
}
