import { useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { ArrowUpRight, Receipt } from 'lucide-react';
import type { createClient } from '../../lib/supabase/client';
import { handoffLabel, type ConversationSummary } from '../../lib/whatsapp/conversations';
import type { ContactCase, InboxContact } from '../../lib/whatsapp/contact-inbox';
import { Button, CodeStamp, Dialog, StatusBadge } from '../ui/crm';
import { ETAPAS_PIPELINE, useAjuste } from '../../lib/ajustes';
import type { ClientSale } from '../../lib/whatsapp/client-sales';
import { LinkNoticeStatus } from './CreateContactOpportunityDialog';
import { RealConversationCapturedLead } from './RealConversationCapturedLead';
import type { HandoffAction } from './HandoffControl';

export const cardActionClass = 'flex min-h-11 items-center justify-center gap-1.5 rounded-control border px-3 py-2 text-center font-semibold transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent';
type Supabase = ReturnType<typeof createClient>;

function SaleLinks({ id, canQuote }: { id: string; canQuote: boolean }) {
  const href = `/ventas?oportunidad=${encodeURIComponent(id)}`;
  return <div className="mx-4 mb-4 grid gap-2">
    <Link href={href} prefetch={false} className={`${cardActionClass} border-accent-line bg-accent-soft text-accent-ink hover:bg-accent-line`}>
      Abrir oportunidad <ArrowUpRight size={16} aria-hidden />
    </Link>
    {canQuote && <Link href={`${href}&tab=cotizaciones`} prefetch={false} className={`${cardActionClass} border-line text-ink hover:bg-surface-muted`}>
      <Receipt size={16} aria-hidden /> Cotizar
    </Link>}
  </div>;
}

export function OpportunityDetails({ conversation, supabase, canQuote, canRetry, onRefresh }: {
  conversation: ConversationSummary; supabase: Supabase; canQuote: boolean; canRetry: boolean; onRefresh: () => void;
}) {
  const id = conversation.opportunity_id;
  if (!id) return null;
  const notice = conversation.opportunity_link?.notice;
  return <>
    {canRetry && notice && <LinkNoticeStatus key={`notice:${id}`} opportunityId={id} notice={notice} onRefresh={onRefresh} />}
    <SaleLinks id={id} canQuote={canQuote} />
    <RealConversationCapturedLead key={id} supabase={supabase} opportunityId={id} />
  </>;
}

/**
 * Every sale of the contact's client, newest first. The chat belongs to the client, so the card is
 * not limited to the sale the assistant serves; that one is marked. Linked sales keep their notice
 * status and captured data.
 */
export function ClientSalesSection({ sales, contexts, supabase, canQuote, canManage, onRefresh }: {
  sales: ClientSale[]; contexts: ConversationSummary[]; supabase: Supabase; canQuote: boolean; canManage: boolean; onRefresh: () => void;
}) {
  const names = useAjuste('pipeline_etapas').valor.nombres;
  const stageLabel = (stage: string | null) => (stage && (names[stage]?.trim() || ETAPAS_PIPELINE.find(item => item.id === stage)?.label)) || stage || 'Sin etapa';
  return <section aria-label="Oportunidades del cliente" className="pb-2">
    <h3 className="t-section px-4 pb-2">Oportunidades del cliente</h3>
    {sales.length === 0 && <p className="t-caption px-4 pb-3">Este cliente todavía no tiene oportunidades.</p>}
    {sales.map(sale => {
      const linked = contexts.find(item => item.opportunity_id === sale.opportunity_id);
      return <section key={sale.opportunity_id} aria-label={`${sale.code} · ${sale.title}`} className="border-t border-line-subtle pt-3">
        <h4 className="space-x-2 px-4 font-semibold"><CodeStamp>{sale.code}</CodeStamp><span>{sale.title}</span></h4>
        <p className="flex flex-wrap gap-1.5 px-4 pb-3 pt-1.5">
          {sale.serving && <StatusBadge tone="success">Atiende este chat</StatusBadge>}
          <StatusBadge tone={sale.lost ? 'danger' : 'neutral'} icon={false}>{sale.lost ? 'Perdida' : stageLabel(sale.stage)}</StatusBadge>
        </p>
        {linked
          ? <OpportunityDetails conversation={linked} supabase={supabase} canQuote={canQuote} canRetry={canManage} onRefresh={onRefresh} />
          : <SaleLinks id={sale.opportunity_id} canQuote={canQuote} />}
      </section>;
    })}
  </section>;
}

type Feedback = { tone: 'alert' | 'status'; text: string };

function feedback(body: Record<string, unknown> | null, ok: boolean, action: HandoffAction): Feedback {
  if (ok && body?.status === 'applied') return { tone: 'status', text: action === 'resolve' ? 'El asistente cerró la contingencia.' : 'El asistente registró que atiendes la derivación.' };
  if (ok && body?.status === 'retryable') return { tone: 'alert', text: 'El asistente no respondió. Puedes reintentar.' };
  if (ok && body?.status === 'rejected') return { tone: 'alert', text: 'El asistente rechazó el cambio de la derivación.' };
  switch (body?.error) {
    case 'handoff_changed': return { tone: 'alert', text: 'La derivación cambió. No se realizó la acción.' };
    case 'no_open_handoff': return { tone: 'alert', text: 'La derivación ya no está abierta. No se realizó la acción.' };
    case 'already_acknowledged': return { tone: 'alert', text: 'La derivación ya fue atendida.' };
    case 'forbidden': return { tone: 'alert', text: 'No tienes permiso para gestionar esta derivación.' };
    case 'command_in_progress': return { tone: 'alert', text: 'Hay una solicitud en curso para esta derivación.' };
    case 'result_unrecorded': return { tone: 'alert', text: 'No se pudo confirmar el resultado. Revisa el estado antes de reintentar.' };
    case 'chat_commands_unavailable': return { tone: 'alert', text: 'La conexión con el asistente aún no está activa.' };
    default: return { tone: 'alert', text: 'No se pudo confirmar la acción. Revisa el estado antes de reintentar.' };
  }
}

type CaseCommand = 'pending' | Feedback;

function CaseFeedback({ result, caseId }: { result: Feedback; caseId?: string }) {
  return <p role={result.tone} className={`text-xs ${result.tone === 'alert' ? 'text-danger' : 'text-ink-muted'}`}>
    {caseId && `Caso ${caseId}: `}{result.text}
  </p>;
}

function CaseCard({ item, opportunity, supabase, command, onAction }: {
  item: ContactCase; opportunity?: ConversationSummary; supabase: Supabase; command?: CaseCommand;
  onAction: (item: ContactCase, action: HandoffAction) => void;
}) {
  const [allowed, setAllowed] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const busy = command === 'pending';
  useEffect(() => {
    let active = true;
    void (async () => {
      try {
        const { data, error } = item.opportunity_id
          ? await supabase.rpc('whatsapp_episode_handoff_state', {
            p_opportunity_id: item.opportunity_id, p_conversation_id: item.conversation_id,
          })
          : await supabase.rpc('whatsapp_conversation_chat_state', { p_conversation_id: item.conversation_id });
        if (active) setAllowed(!error && data?.can_manage_handoff === true && data.handoff?.handoff_id === item.handoff_id);
      } catch {
        if (active) setAllowed(false);
      }
    })();
    return () => { active = false; };
  }, [item, supabase]);

  return <section aria-label={`Caso ${item.handoff_id}`} className="space-y-2 border-t border-line-subtle px-4 py-3">
    <h4 className="font-semibold">Caso {item.handoff_id}</h4>
    <p className="t-caption">{opportunity?.code ?? item.opportunity_id ?? item.conversation_id} · {handoffLabel(item)}</p>
    {allowed && <div className="flex flex-wrap gap-2">
      {item.state === 'notified' && <Button size="sm" variant="primary" disabled={busy} onClick={() => onAction(item, 'acknowledge')}>Atender</Button>}
      <Button size="sm" disabled={busy} onClick={() => setConfirming(true)}>Resolver</Button>
    </div>}
    {busy ? <p role="status" className="t-caption">Enviando al asistente…</p> : command && <CaseFeedback result={command} />}
    <Dialog open={confirming} size="sm" title={`¿Resolver el caso ${item.handoff_id}?`} onClose={() => setConfirming(false)}
      description="El asistente cerrará esta derivación. El historial del contacto seguirá disponible."
      footer={<>
        <Button onClick={() => setConfirming(false)}>Cancelar</Button>
        <Button variant="primary" disabled={busy || !allowed} onClick={() => { setConfirming(false); onAction(item, 'resolve'); }}>Resolver</Button>
      </>} />
  </section>;
}

function ContactCases({ cases, opportunities, supabase, onRefresh }: {
  cases: ContactCase[]; opportunities: ConversationSummary[]; supabase: Supabase; onRefresh: () => void;
}) {
  const [commands, setCommands] = useState(() => new Map<string, CaseCommand>());
  const inFlight = useRef(new Set<string>());
  const active = useRef(true);
  useEffect(() => {
    active.current = true;
    return () => { active.current = false; };
  }, []);

  async function run(item: ContactCase, action: HandoffAction) {
    const id = item.handoff_id;
    // Claim synchronously: two clicks can reach this handler before React disables the buttons.
    if (inFlight.current.has(id)) return;
    inFlight.current.add(id);
    setCommands(current => new Map(current).set(id, 'pending'));
    let result: Feedback;
    try {
      const response = await fetch('/api/integrations/whatsapp/handoff', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, cache: 'no-store',
        body: JSON.stringify({ conversation_id: item.conversation_id,
          ...(item.opportunity_id ? { opportunity_id: item.opportunity_id } : {}), action, expected_handoff_id: item.handoff_id }),
      });
      const body = await response.json().catch(() => null) as Record<string, unknown> | null;
      result = feedback(body, response.ok, action);
    } catch {
      result = feedback(null, false, action);
    }
    inFlight.current.delete(id);
    if (!active.current) return;
    setCommands(current => {
      const next = new Map(current);
      next.delete(id);
      return next.set(id, result);
    });
    onRefresh();
  }

  // Keep the most recent completion for a removed case visible, labelled with its original ID.
  // Still-open cases keep their own feedback, including while a different case is refreshed.
  const removed = [...commands].reverse().find(([id, command]) => command !== 'pending' && !cases.some(item => item.handoff_id === id));
  if (!cases.length && !removed) return null;
  return <section aria-label="Casos derivados" className="pb-3">
    <h3 className="t-section px-4 pb-2">Casos derivados</h3>
    {removed && removed[1] !== 'pending' && <div className="px-4 pb-2"><CaseFeedback result={removed[1]} caseId={removed[0]} /></div>}
    {cases.map(item => <CaseCard key={JSON.stringify([item.handoff_id, item.conversation_id, item.opportunity_id])}
      item={item} opportunity={opportunities.find(sale => sale.opportunity_id === item.opportunity_id)} supabase={supabase}
      command={commands.get(item.handoff_id)} onAction={run} />)}
  </section>;
}

export function ContactConversationCards({ contact, single, sales, supabase, canQuote, canManage, onRefresh }: {
  contact: InboxContact; single?: ConversationSummary; supabase: Supabase; canQuote: boolean; canManage: boolean; onRefresh: () => void;
  /** All the client's sales; without it (still loading or unavailable) only the linked ones are listed. */
  sales?: ClientSale[];
}) {
  const opportunities = contact.contexts.filter(item => item.opportunity_id !== null);
  return <>
    {sales && <ClientSalesSection sales={sales} contexts={opportunities} supabase={supabase} canQuote={canQuote} canManage={canManage} onRefresh={onRefresh} />}
    {!sales && !single && opportunities.length > 0 && <section aria-label="Oportunidades" className="pb-2">
      <h3 className="t-section px-4 pb-2">Oportunidades</h3>
      {opportunities.map(item => <section key={item.opportunity_id} aria-label={[item.code, item.title].filter(Boolean).join(' · ') || `Oportunidad ${item.opportunity_id}`}
        className="border-t border-line-subtle pt-3">
        <h4 className="space-x-2 px-4 pb-3 font-semibold">{item.code && <CodeStamp>{item.code}</CodeStamp>}<span>{item.title || item.opportunity_id}</span></h4>
        <OpportunityDetails conversation={item} supabase={supabase} canQuote={canQuote} canRetry={canManage} onRefresh={onRefresh} />
      </section>)}
    </section>}
    <ContactCases key={contact.contact_id} cases={contact.handoffs} opportunities={opportunities} supabase={supabase} onRefresh={onRefresh} />
  </>;
}
