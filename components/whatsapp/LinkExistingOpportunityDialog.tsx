'use client';

import { useEffect, useId, useState, type FormEvent } from 'react';
import { Button, Dialog, Field } from '../ui/crm';

const endpoint = '/api/integrations/whatsapp/contact-opportunity';
type Candidate = { opportunity_id: string; code: string; title: string };
export type ExistingLinkReceipt = { opportunityId: string; eventId: string; botResult: 'applied' | 'duplicate' | null };
const refusals: Record<string, string> = {
  forbidden: 'Solo la persona vendedora asignada o un administrador puede vincular esta oportunidad.',
  contact_not_linked: 'Esta conversación no tiene un cliente registrado. No se realizó el vínculo.',
  opportunity_exists: 'El vínculo o la oportunidad ya no está disponible. Actualiza la ficha para revisar su estado.',
  ambiguous_customer: 'El contacto tiene vínculos con más de un cliente. No se realizó el vínculo.',
  phone_required: 'Falta un teléfono válido en el contacto de WhatsApp.',
  chat_commands_unavailable: 'La integración con WhatsApp no está disponible.',
  command_in_progress: 'Se está enviando otro aviso para este contacto. Espera a que termine y vuelve a abrir el formulario.',
};
async function post(body: object, signal?: AbortSignal) {
  const response = await fetch(endpoint, { method: 'POST', headers: { 'Content-Type': 'application/json' }, cache: 'no-store', body: JSON.stringify(body), signal });
  const data = await response.json();
  if (!response.ok) throw new Error(typeof data?.error === 'string' ? refusals[data.error] ?? 'No se pudo completar la acción.' : 'No se pudo completar la acción.');
  return data;
}

export function LinkExistingOpportunityDialog({ contactId, episodeIds, onClose, onLinked }: {
  contactId: string; episodeIds: string[]; onClose: () => void; onLinked: (receipt: ExistingLinkReceipt) => void;
}) {
  const formId = useId();
  const [choice, setChoice] = useState('');
  const episode = episodeIds.length === 1 ? episodeIds[0] : episodeIds.includes(choice) ? choice : '';
  const [options, setOptions] = useState<{ episode: string; rows: Candidate[]; error?: string }>();
  const [selected, setSelected] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const current = options?.episode === episode ? options : undefined;
  const valid = current?.rows.some(row => row.opportunity_id === selected) === true;

  useEffect(() => {
    if (!episode) return;
    const controller = new AbortController();
    void post({ action: 'link_candidates', contact_id: contactId, conversation_id: episode }, controller.signal)
      .then(data => {
        if (!controller.signal.aborted) setOptions({ episode, rows: Array.isArray(data.opportunities) ? data.opportunities : [] });
      })
      .catch(reason => {
        if (!controller.signal.aborted) setOptions({ episode, rows: [], error: reason instanceof Error ? reason.message : 'No se pudo cargar la lista.' });
      });
    return () => controller.abort();
  }, [contactId, episode]);

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (!episode || !valid || saving) return;
    setSaving(true);
    setError('');
    try {
      const result = await post({ action: 'link_existing', contact_id: contactId, conversation_id: episode, opportunity_id: selected });
      if (result.opportunity_id !== selected || typeof result.event_id !== 'string') throw new Error('No se recibió el comprobante. Actualiza la ficha antes de volver a intentar.');
      onLinked({ opportunityId: selected, eventId: result.event_id, botResult: result.bot_result === 'applied' || result.bot_result === 'duplicate' ? result.bot_result : null });
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'No se pudo confirmar el vínculo. Actualiza la ficha.');
    } finally {
      setSaving(false);
    }
  }

  return <Dialog open onClose={() => { if (!saving) onClose(); }} title="Vincular oportunidad existente"
    description="Vincula una oportunidad de este cliente y avisa al asistente de WhatsApp. No se crea otra oportunidad."
    footer={<div className="flex w-full flex-col gap-2 sm:flex-row sm:justify-end">
      <Button onClick={onClose} disabled={saving}>Cancelar</Button>
      <Button variant="primary" type="submit" form={formId} disabled={saving || !valid}>{saving ? 'Vinculando…' : 'Confirmar vínculo'}</Button>
    </div>}>
    <form id={formId} onSubmit={submit} className="space-y-4 break-words text-sm text-ink">
      {episodeIds.length > 1 && <Field label="Conversación de WhatsApp" required>
        {props => <select {...props} className="hg-field" required value={episode} disabled={saving} onChange={event => { setChoice(event.target.value); setSelected(''); setError(''); }}>
          <option value="">Selecciona una conversación</option>
          {episodeIds.map(id => <option key={id} value={id}>{id}</option>)}
        </select>}
      </Field>}
      {episode && !current && <p role="status">Buscando oportunidades…</p>}
      {current?.error && <p role="alert" className="text-danger">{current.error}</p>}
      {current && !current.error && current.rows.length === 0 && <p role="status">No hay oportunidades disponibles para vincular.</p>}
      {current && current.rows.length > 0 && <Field label="Oportunidad existente" required>
        {props => <select {...props} className="hg-field" required value={selected} disabled={saving} onChange={event => setSelected(event.target.value)}>
          <option value="">Selecciona una oportunidad</option>
          {current.rows.map(row => <option key={row.opportunity_id} value={row.opportunity_id}>{row.code ? `${row.code} — ` : ''}{row.title}</option>)}
        </select>}
      </Field>}
      {error && <p role="alert" className="text-danger">{error}</p>}
    </form>
  </Dialog>;
}
