import { useState, type Ref } from 'react';
import Link from 'next/link';
import { ArrowUpRight, Plus, Receipt, X } from 'lucide-react';
import type { createClient } from '../../lib/supabase/client';
import { contactLabel, type ConversationSummary } from '../../lib/whatsapp/conversations';
import { CodeStamp } from '../ui/crm';
import { ContactAvatar } from './ChatPrimitives';
import { RealConversationCapturedLead } from './RealConversationCapturedLead';
import { CreateContactOpportunityDialog, LinkNoticeStatus } from './CreateContactOpportunityDialog';

const actionClass = 'flex min-h-11 items-center justify-center gap-1.5 rounded-control border px-3 py-2 text-center font-semibold transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent';

export function RealConversationDetails({ conversation, supabase, canQuote, canCreateOpportunity, onOpportunityCreated, titleId, closeRef, onClose }: {
  conversation: ConversationSummary;
  supabase: ReturnType<typeof createClient>;
  canQuote: boolean;
  /** Active sellers and admins can create an opportunity for an eligible 1.3 contact. */
  canCreateOpportunity: boolean;
  /** Re-read the list: the conversation now carries the opportunity. */
  onOpportunityCreated: () => void;
  titleId: string;
  closeRef: Ref<HTMLButtonElement>;
  onClose: () => void;
}) {
  const { phone, code, title, opportunity_id: opportunityId, assigned_name: assignedName } = conversation;
  const name = contactLabel(conversation);
  const [creating, setCreating] = useState(false);
  const link = conversation.opportunity_link;
  const opportunityHref = opportunityId && `/ventas?oportunidad=${encodeURIComponent(opportunityId)}`;
  return <section aria-labelledby={titleId} className="flex h-full min-h-0 min-w-0 flex-col bg-surface">
    <div className="flex h-15 shrink-0 items-center justify-between gap-2 border-b border-line-subtle bg-surface-muted pl-4 pr-2 text-ink">
      <h2 id={titleId} className="truncate text-base font-semibold">Ficha del cliente</h2>
      <button ref={closeRef} type="button" aria-label="Cerrar ficha del cliente" onClick={onClose}
        className="grid size-10 shrink-0 cursor-pointer place-items-center rounded-full text-ink-muted transition-colors hover:bg-surface hover:text-ink focus-visible:outline-2 focus-visible:outline-accent">
        <X size={18} aria-hidden />
      </button>
    </div>
    <div className="min-h-0 flex-1 overflow-y-auto text-sm leading-5 text-ink [overflow-wrap:anywhere]">
      <div className="flex flex-col items-center gap-1.5 bg-success-soft px-4 py-5 text-center">
        <ContactAvatar name={name} size="xl" />
        <p className="t-section">{name}</p>
      </div>
      <dl className="m-4 divide-y divide-line-subtle rounded-control border border-line">
        {phone && <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-0.5 px-3 py-2.5"><dt className="t-caption">Teléfono</dt><dd className="t-num font-semibold">{phone}</dd></div>}
        {code ? <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1 px-3 py-2.5">
          <dt className="t-caption">Oportunidad</dt>
          <dd className="min-w-0 text-right"><CodeStamp>{code}</CodeStamp>{title && <span className="mt-1 block font-medium">{title}</span>}</dd>
        </div> : <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1 px-3 py-2.5">
          <dt className="t-caption">Oportunidad</dt>
          <dd className="min-w-0 text-right font-medium">Sin oportunidad en el CRM</dd>
        </div>}
        {!opportunityId && assignedName && <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1 px-3 py-2.5">
          <dt className="t-caption">Derivada a</dt>
          <dd className="min-w-0 text-right font-medium">{assignedName}</dd>
        </div>}
      </dl>
      {canCreateOpportunity && link?.can_create && <div className="mx-4 mb-4 grid gap-2">
        <button type="button" onClick={() => setCreating(true)} className={`${actionClass} cursor-pointer border-accent-line bg-accent-soft text-accent-ink hover:bg-accent-line`}>
          <Plus size={16} aria-hidden /> Crear oportunidad
        </button>
        {/* Mounted only while open: it reads the sale types setting. */}
        {creating && <CreateContactOpportunityDialog conversation={conversation} open onClose={() => setCreating(false)}
          onCreated={() => { setCreating(false); onOpportunityCreated(); }} />}
      </div>}
      {canCreateOpportunity && opportunityId && link?.notice && <LinkNoticeStatus key={`notice:${opportunityId}`}
        opportunityId={opportunityId} notice={link.notice} onRefresh={onOpportunityCreated} />}
      {opportunityHref && <div className="mx-4 mb-4 grid gap-2">
        <Link href={opportunityHref} prefetch={false} className={`${actionClass} border-accent-line bg-accent-soft text-accent-ink hover:bg-accent-line`}>
          Abrir oportunidad <ArrowUpRight size={16} aria-hidden />
        </Link>
        {canQuote && <Link href={`${opportunityHref}&tab=cotizaciones`} prefetch={false} className={`${actionClass} border-line text-ink hover:bg-surface-muted`}>
          <Receipt size={16} aria-hidden /> Cotizar
        </Link>}
      </div>}
      {opportunityId && <RealConversationCapturedLead key={opportunityId} supabase={supabase} opportunityId={opportunityId} />}
    </div>
  </section>;
}
