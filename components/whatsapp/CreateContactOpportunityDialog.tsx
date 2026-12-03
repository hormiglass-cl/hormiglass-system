'use client';

import { useId, useState, type FormEvent } from 'react';
import { ChevronDown } from 'lucide-react';
import { Button, Dialog, Field, TextInput } from '../ui/crm';
import { useAjuste } from '../../lib/ajustes';
import { contactLabel, type ConversationSummary } from '../../lib/whatsapp/conversations';
import type { LinkNotice, Modality } from '../../lib/integrations/whatsapp/contact-opportunity';
import type { createClient } from '../../lib/supabase/client';
import { newSaleRow } from '../../lib/whatsapp/client-sales';

const ROUTE = '/api/integrations/whatsapp/contact-opportunity';
const refusals: Record<string, string> = {
  contact_not_linked: 'Esta conversación todavía no está asociada a un cliente de WhatsApp; no se puede crear la oportunidad desde aquí.',
  opportunity_exists: 'Este cliente ya tiene una oportunidad abierta.',
  forbidden: 'Solo vendedores y administradores pueden crear oportunidades.',
  phone_required: 'Aún no se conoce el teléfono del cliente.',
  ambiguous_customer: 'Hay más de un cliente con este teléfono. Crea la oportunidad desde Ventas.',
  rut_required: 'Falta el RUT del cliente.',
  chat_commands_unavailable: 'La integración con WhatsApp no está disponible.',
  command_in_progress: 'El aviso se está enviando. Intenta de nuevo en un minuto.',
  nothing_to_resend: 'No hay un aviso pendiente para reenviar. Se está actualizando su estado.',
};
const refusal = (code: string) => refusals[code] ?? 'No se pudo completar la acción. Intenta nuevamente.';

async function post(payload: Record<string, unknown>): Promise<{ ok: true } | { ok: false; error: string }> {
  try {
    const response = await fetch(ROUTE, { method: 'POST', headers: { 'Content-Type': 'application/json' }, cache: 'no-store', body: JSON.stringify(payload) });
    const body = await response.json().catch(() => null) as Record<string, unknown> | null;
    if (response.ok && body && typeof body.opportunity_id === 'string' && body.notice && typeof body.notice === 'object') return { ok: true };
    return { ok: false, error: body && typeof body.error === 'string' ? body.error : 'command_failed' };
  } catch {
    return { ok: false, error: 'network' };
  }
}

/** A sale created only in the CRM: the chat keeps serving its current sale and the assistant is not notified. */
export type PlainSale = { supabase: ReturnType<typeof createClient>; customerId: string; sellerId: string | null; servingCode?: string };

/**
 * Same fields as the «Nueva oportunidad» form in Ventas; the customer comes from the conversation.
 * Without `plain`, the sale is linked to the chat and the assistant is notified; with it, it is only created.
 */
export function CreateContactOpportunityDialog({ conversation, episodeIds, plain, open, onClose, onCreated }: {
  conversation: Pick<ConversationSummary, 'contact_name' | 'phone'> & Partial<Pick<ConversationSummary, 'conversation_id'>>;
  episodeIds?: string[];
  plain?: PlainSale;
  open: boolean;
  onClose: () => void;
  onCreated: () => void;
}) {
  const formId = useId();
  const tiposVenta = useAjuste('tipos_venta').valor.lista;
  const [title, setTitle] = useState('');
  const [episodeChoice, setEpisodeChoice] = useState('');
  const episode = plain ? 'crm' : episodeIds === undefined ? conversation.conversation_id
    : episodeChoice ? (episodeIds.includes(episodeChoice) ? episodeChoice : undefined)
    : episodeIds.length === 1 ? episodeIds[0] : undefined;
  const [saleType, setSaleType] = useState('Instalación');
  const [modality, setModality] = useState<Modality>('instalacion');
  const [dueDate, setDueDate] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');

  function close() {
    setError('');
    onClose();
  }

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (!title.trim() || !episode || saving) return;
    setSaving(true);
    setError('');
    if (plain) {
      const { error: failure } = await plain.supabase.from('oportunidades').insert([newSaleRow({
        title: title.trim(), customerId: plain.customerId, sellerId: plain.sellerId, saleType, modality, dueDate: dueDate || null, origin: 'WhatsApp',
      })]);
      setSaving(false);
      if (failure) {
        setError('No se pudo crear la oportunidad. Intenta nuevamente.');
        return;
      }
    } else {
      const result = await post({ action: 'create', conversation_id: episode, title, sale_type: saleType, modality, due_date: dueDate || null });
      setSaving(false);
      if (!result.ok) {
        setError(refusal(result.error));
        return;
      }
    }
    setTitle('');
    setDueDate('');
    onCreated();
  }

  const selectClass = 'hg-field cursor-pointer appearance-none pr-8 transition-colors';
  return <Dialog open={open} onClose={close} title="Crear oportunidad"
    description={plain
      ? `Se crea en Ventas a tu nombre. ${plain.servingCode ? `El asistente de WhatsApp sigue atendiendo ${plain.servingCode}.` : 'No se envía aviso al asistente de WhatsApp.'}`
      : 'Se crea en Ventas a tu nombre y se envía un aviso al asistente de WhatsApp.'}
    footer={<div className="flex w-full flex-col gap-2 sm:flex-row sm:justify-end">
      <Button onClick={close}>Cancelar</Button>
      <Button variant="primary" type="submit" form={formId} disabled={saving || !title.trim() || !episode}
        className="disabled:cursor-not-allowed disabled:opacity-50">{saving ? 'Creando…' : 'Crear oportunidad'}</Button>
    </div>}>
    <form id={formId} onSubmit={submit} className="space-y-4 break-words text-sm text-ink">
      <dl className="divide-y divide-line-subtle rounded-control border border-line">
        <div className="flex flex-wrap justify-between gap-x-3 px-3 py-2"><dt className="t-caption">Cliente</dt><dd className="font-semibold">{contactLabel(conversation)}</dd></div>
        {conversation.phone && <div className="flex flex-wrap justify-between gap-x-3 px-3 py-2"><dt className="t-caption">Teléfono</dt><dd className="t-num font-semibold">{conversation.phone}</dd></div>}
      </dl>
      {!plain && episodeIds && (episodeIds.length > 1 || !episode) && <Field label="Conversación de WhatsApp" required>
        {props => <select {...props} className={selectClass} required value={episode ?? ''} onChange={event => setEpisodeChoice(event.target.value)}>
          <option value="">Selecciona una conversación</option>
          {episodeIds.map(id => <option key={id} value={id}>{id}</option>)}
        </select>}
      </Field>}
      <Field label="Título de la oportunidad" required>
        {props => <TextInput {...props} required maxLength={200} value={title} placeholder="Ej. Pavimentación Pastelones Obra Apoquindo"
          onChange={event => setTitle(event.target.value)} />}
      </Field>
      <Field label="Tipo de venta" required>
        {props => <div className="relative">
          <select {...props} className={selectClass} value={saleType} onChange={event => setSaleType(event.target.value)}>
            {tiposVenta.map(tipo => <option key={tipo} value={tipo}>{tipo}</option>)}
          </select>
          <ChevronDown size={14} aria-hidden className="pointer-events-none absolute right-2.5 top-1/2 -translate-y-1/2 text-ink-muted" />
        </div>}
      </Field>
      <Field label="Sólo material o instalación">
        {props => <div className="relative">
          <select {...props} className={selectClass} value={modality} onChange={event => setModality(event.target.value as Modality)}>
            <option value="solo_material">Sólo material</option>
            <option value="instalacion">Instalación</option>
          </select>
          <ChevronDown size={14} aria-hidden className="pointer-events-none absolute right-2.5 top-1/2 -translate-y-1/2 text-ink-muted" />
        </div>}
      </Field>
      <Field label="Fecha límite de término del trabajo">
        {props => <input {...props} type="date" className="hg-field" value={dueDate} onChange={event => setDueDate(event.target.value)} />}
      </Field>
      {error && <p role="alert" className="rounded-control border border-danger-line bg-danger-soft p-3 text-danger">{error}</p>}
    </form>
  </Dialog>;
}

/** What happened to the notice to the bot; a notice that did not arrive can be resent. */
export function LinkNoticeStatus({ opportunityId, notice, onRefresh }: { opportunityId: string; notice: LinkNotice; onRefresh: () => void }) {
  const [sending, setSending] = useState(false);
  const [error, setError] = useState('');
  const { status, error_code: code } = notice;
  const action = notice.source === 'existing' ? 'vinculada' : 'creada';

  async function resend() {
    setSending(true);
    setError('');
    const result = await post({ action: 'resend', opportunity_id: opportunityId });
    setSending(false);
    if (!result.ok) setError(refusal(result.error));
    if (result.ok || result.error === 'nothing_to_resend') onRefresh();
  }

  if (status === 'applied') return <p role="status" className="mx-4 mb-4 rounded-control border border-line bg-success-soft p-3 text-sm">Oportunidad {action}. El asistente fue avisado.</p>;
  if (status === 'rejected' || status === 'ignored_stale') {
    return <p role="status" className="mx-4 mb-4 rounded-control border border-danger-line bg-danger-soft p-3 text-sm text-danger">
      Oportunidad {action}, pero el asistente rechazó el aviso{code ? ` (${code})` : ''}.
    </p>;
  }
  return <div role="status" className="mx-4 mb-4 space-y-2 rounded-control border border-line bg-surface-muted p-3 text-sm">
    <p>Oportunidad {action}, pero el asistente todavía no confirmó el aviso.</p>
    <Button size="sm" onClick={resend} disabled={sending}>{sending ? 'Reintentando…' : 'Reintentar aviso'}</Button>
    {error && <p className="text-danger">{error}</p>}
  </div>;
}
