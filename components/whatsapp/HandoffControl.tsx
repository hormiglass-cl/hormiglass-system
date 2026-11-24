'use client';

import { useState } from 'react';
import type { HandoffSummary } from '../../lib/whatsapp/conversations';
import { Button, Dialog } from '../ui/crm';

export type HandoffAction = 'acknowledge' | 'resolve';

/** Result of the last «Atender» / «Cerrar contingencia» (or the acknowledgement sent after a take). */
export type HandoffFeedback =
  | { kind: 'outcome'; action: HandoffAction; status: string; error_code: string | null }
  | { kind: 'refusal'; action: HandoffAction; error: string };

type Message = { text: string; tone: 'status' | 'alert'; code?: string };

const REFUSALS: Record<string, string> = {
  forbidden: 'No tienes permiso para atender o cerrar esta derivación.',
  already_acknowledged: 'La derivación ya fue atendida.',
  no_open_handoff: 'Esta conversación ya no tiene una derivación abierta.',
  chat_not_linked: 'Esta oportunidad ya no tiene un chat de WhatsApp vinculado.',
  command_in_progress: 'Hay otra solicitud en curso para esta derivación. Espera unos segundos.',
  chat_commands_unavailable: 'La conexión con el asistente aún no está activa.',
  result_unrecorded: 'No se pudo confirmar el resultado; revisa el estado en unos segundos.',
  network: 'No se pudo enviar la solicitud. Revisa tu conexión e inténtalo de nuevo.',
};

const REJECTIONS: Record<string, string> = {
  invalid_transition: 'El asistente no aceptó el cambio de estado de la derivación.',
  unknown_handoff: 'El asistente no reconoce esta derivación.',
};

function describe(feedback: HandoffFeedback): Message | null {
  if (feedback.kind === 'refusal') {
    const text = REFUSALS[feedback.error];
    return text
      ? { text, tone: feedback.error === 'result_unrecorded' ? 'status' : 'alert' }
      : { text: 'No se pudo completar la solicitud.', tone: 'alert', code: feedback.error };
  }
  switch (feedback.status) {
    case 'applied': return { text: feedback.action === 'resolve' ? 'El asistente cerró la contingencia.' : 'El asistente registró que atiendes la derivación.', tone: 'status' };
    case 'retryable': return { text: 'El asistente no respondió. Puedes reintentar.', tone: 'alert' };
    case 'rejected': {
      const code = feedback.error_code ?? 'rejected';
      return { text: REJECTIONS[code] ?? 'El asistente rechazó la solicitud. Si se repite, avisa a soporte.', tone: 'alert', code };
    }
    case 'unrecorded': return { text: REFUSALS.result_unrecorded, tone: 'status' };
    default: return null;
  }
}

/**
 * «Atender» while the handoff is notified and «Cerrar contingencia» (confirmed) while it is open.
 * Shows only what the bot confirmed: the state comes from the re-read chat state, never from the click.
 */
export function HandoffControl({ handoff, sending = false, feedback, onAction }: {
  /** The open handoff the user may act on; null once it is closed (only the feedback remains). */
  handoff: HandoffSummary | null;
  sending?: boolean;
  feedback?: HandoffFeedback;
  onAction: (action: HandoffAction) => void;
}) {
  const [confirming, setConfirming] = useState(false);
  const message = sending || !feedback ? null : describe(feedback);
  if (!handoff && !message) return null;
  return <section aria-label="Derivación" className="shrink-0 border-b border-warning-line bg-warning-soft px-4 py-2 text-sm text-ink">
    <h3 className="sr-only">Derivación</h3>
    {handoff && <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
      <p className="min-w-0 flex-1 text-[13px]">Contingencia derivada por el asistente</p>
      <div className="flex flex-wrap gap-2">
        {handoff.state === 'notified' && <Button size="sm" className="rounded-full" variant="primary" disabled={sending} onClick={() => onAction('acknowledge')}>Atender</Button>}
        <Button size="sm" className="rounded-full" disabled={sending} onClick={() => setConfirming(true)}>Cerrar contingencia</Button>
      </div>
    </div>}
    {sending && <p role="status" className="mt-2 text-xs text-ink-muted">Enviando al asistente…</p>}
    {message && <div role={message.tone} className={`mt-2 text-xs ${message.tone === 'alert' ? 'text-danger' : 'text-ink-muted'}`}>
      <p>{message.text}</p>
      {message.code && <p className="mt-0.5 text-ink-muted">Código: {message.code}</p>}
    </div>}
    <Dialog open={confirming} size="sm" title="¿Cerrar la contingencia?" onClose={() => setConfirming(false)}
      description="El asistente cerrará la conversación con el cliente. Si vuelve a escribir, se abrirá una conversación nueva."
      footer={<>
        <Button onClick={() => setConfirming(false)}>Cancelar</Button>
        <Button variant="primary" onClick={() => { setConfirming(false); onAction('resolve'); }}>Cerrar contingencia</Button>
      </>} />
  </section>;
}
