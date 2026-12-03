import { useEffect, useState, type Ref } from 'react';
import { Link2, Plus, X } from 'lucide-react';
import type { createClient } from '../../lib/supabase/client';
import { contactLabel, type ConversationSummary } from '../../lib/whatsapp/conversations';
import type { InboxContact } from '../../lib/whatsapp/contact-inbox';
import { CodeStamp } from '../ui/crm';
import { ContactAvatar } from './ChatPrimitives';
import { CreateContactOpportunityDialog } from './CreateContactOpportunityDialog';
import { LinkExistingOpportunityDialog, type ExistingLinkReceipt } from './LinkExistingOpportunityDialog';
import { cardActionClass, ContactConversationCards, OpportunityDetails } from './ContactConversationCards';
import { readClientSales, type ClientSales } from '../../lib/whatsapp/client-sales';

/** The contact's client sales; re-read on `revision` and when the window regains focus (a sale created in Ventas). */
function useClientSales(supabase: ReturnType<typeof createClient>, contactId: string | undefined, revision: number) {
  const [result, setResult] = useState<ClientSales | null>(null);
  const [focus, setFocus] = useState(0);
  useEffect(() => {
    const refresh = () => setFocus(value => value + 1);
    window.addEventListener('focus', refresh);
    return () => window.removeEventListener('focus', refresh);
  }, []);
  useEffect(() => {
    if (!contactId) return;
    let active = true;
    void readClientSales(supabase, contactId).then(value => { if (active) setResult(value); });
    return () => { active = false; };
  }, [supabase, contactId, revision, focus]);
  return contactId ? result : null;
}

export function RealConversationDetails({ conversation, contact, supabase, canQuote, canCreateOpportunity, onOpportunityCreated, titleId, closeRef, onClose, revision = 0, sellerId = null }: {
  conversation?: ConversationSummary;
  contact?: InboxContact;
  supabase: ReturnType<typeof createClient>;
  canQuote: boolean;
  /** Active sellers and admins can create an opportunity for an eligible 1.3 contact. */
  canCreateOpportunity: boolean;
  /** Re-read the list: the conversation now carries the opportunity. */
  onOpportunityCreated: () => void;
  titleId: string;
  closeRef: Ref<HTMLButtonElement>;
  onClose: () => void;
  /** Changes when the inbox re-reads; the client's sales are read again. */
  revision?: number;
  sellerId?: string | null;
}) {
  const identity = contact ?? conversation!;
  const { phone } = identity;
  const { code, title, opportunity_id: opportunityId, assigned_name: assignedName } = conversation ?? {};
  const name = contactLabel(identity);
  const [creating, setCreating] = useState(false);
  const [linking, setLinking] = useState(false);
  const [receipt, setReceipt] = useState<ExistingLinkReceipt>();
  const canCreate = contact ? contact.episode_ids.length > 0 && contact.opportunity_link?.can_create : conversation?.opportunity_link?.can_create;
  const clientSales = useClientSales(supabase, contact?.contact_id, revision);
  // With the full list of the client's sales, it replaces the single linked-sale summary.
  const fullList = !!clientSales;
  const multipleOpportunities = fullList || (!conversation && contact?.contexts.some(item => item.opportunity_id !== null));
  // A sale the chat cannot serve yet is still created in the CRM, without notifying the assistant.
  const plain = !canCreate && clientSales?.customerId
    ? { supabase, customerId: clientSales.customerId, sellerId, servingCode: clientSales.sales.find(sale => sale.serving)?.code } : undefined;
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
      {(phone || !multipleOpportunities) && <dl className="m-4 divide-y divide-line-subtle rounded-control border border-line">
        {phone && <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-0.5 px-3 py-2.5"><dt className="t-caption">Teléfono</dt><dd className="t-num font-semibold">{phone}</dd></div>}
        {!multipleOpportunities && (code ? <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1 px-3 py-2.5">
          <dt className="t-caption">Oportunidad</dt>
          <dd className="min-w-0 text-right"><CodeStamp>{code}</CodeStamp>{title && <span className="mt-1 block font-medium">{title}</span>}</dd>
        </div> : <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1 px-3 py-2.5">
          <dt className="t-caption">Oportunidad</dt>
          <dd className="min-w-0 text-right font-medium">Sin oportunidad en el CRM</dd>
        </div>)}
        {!opportunityId && assignedName && <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1 px-3 py-2.5">
          <dt className="t-caption">Derivada a</dt>
          <dd className="min-w-0 text-right font-medium">{assignedName}</dd>
        </div>}
      </dl>}
      {canCreateOpportunity && (canCreate || plain) && <div className="mx-4 mb-4 grid gap-2">
        <button type="button" onClick={() => setCreating(true)} className={`${cardActionClass} cursor-pointer border-accent-line bg-accent-soft text-accent-ink hover:bg-accent-line`}>
          <Plus size={16} aria-hidden /> Crear oportunidad
        </button>
        {contact && canCreate && <button type="button" onClick={() => setLinking(true)} className={`${cardActionClass} cursor-pointer border-line bg-surface hover:bg-surface-muted`}>
          <Link2 size={16} aria-hidden /> Vincular oportunidad existente
        </button>}
        {/* Mounted only while open: it reads the sale types setting. */}
        {creating && <CreateContactOpportunityDialog conversation={identity} episodeIds={contact?.episode_ids} plain={plain} open onClose={() => setCreating(false)}
          onCreated={() => { setCreating(false); onOpportunityCreated(); }} />}
      </div>}
      {linking && contact && <LinkExistingOpportunityDialog contactId={contact.contact_id} episodeIds={contact.episode_ids} onClose={() => setLinking(false)}
        onLinked={result => { setReceipt(result); setLinking(false); onOpportunityCreated(); }} />}
      {receipt && <div role="status" className="mx-4 mb-4 rounded-control border border-line bg-surface-muted p-3">
        <p>Oportunidad vinculada. {receipt.botResult ? `Respuesta del asistente: 200 ${receipt.botResult}.` : 'El asistente todavía no confirmó el aviso.'}</p>
        <p>ID del evento: <code>{receipt.eventId}</code></p>
        <p>ID de la oportunidad: <code>{receipt.opportunityId}</code></p>
      </div>}
      {conversation && !fullList && <OpportunityDetails conversation={conversation} supabase={supabase} canQuote={canQuote} canRetry={canCreateOpportunity} onRefresh={onOpportunityCreated} />}
      {contact && <ContactConversationCards contact={contact} single={conversation} sales={clientSales?.sales} supabase={supabase} canQuote={canQuote} canManage={canCreateOpportunity} onRefresh={onOpportunityCreated} />}
    </div>
  </section>;
}
