'use client';

import { useEffect, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import type { createClient } from '../../lib/supabase/client';
import { watchChatState } from '../../lib/whatsapp/chat-refresh';
import { chatRequest, type ChatKey, type HandoffSummary } from '../../lib/whatsapp/conversations';
import { Button } from '../ui/crm';
import { HandoffControl, type HandoffAction, type HandoffFeedback } from './HandoffControl';

export type ChatAction = 'take' | 'release';
export type CommandStatus = 'sending' | 'retryable' | 'applied' | 'ignored_stale' | 'rejected' | 'abandoned';

export type ChatLastCommand = {
  type: 'chat.take' | 'chat.release';
  status: CommandStatus;
  http_status: number | null;
  error_code: string | null;
  holder_crm_seller_id: string | null;
  holder_name: string | null;
  updated_at: string;
};

/** Shape returned by `whatsapp_chat_state` / `whatsapp_conversation_chat_state` (null when there is no chat to attend). */
export type ChatState = {
  ownership_version: number;
  owner: 'bot' | 'human';
  source: string | null;
  holder_crm_seller_id: string | null;
  holder_name: string | null;
  can_take: boolean;
  can_release: boolean;
  last_command: ChatLastCommand | null;
  /** 1.2d: the chat's open contingency handoff, and whether the caller may acknowledge or resolve it. */
  handoff?: HandoffSummary | null;
  can_manage_handoff?: boolean;
};

/** Result of the last click: the route's recorded outcome (`status`) or its refusal (`error`). */
export type ChatFeedback =
  | { kind: 'outcome'; action: ChatAction; status: CommandStatus; error_code: string | null }
  | { kind: 'refusal'; action: ChatAction; error: string };

type Message = { text: string; tone: 'status' | 'alert'; code?: string; retry?: ChatAction };

const REFUSALS: Record<string, string> = {
  forbidden: 'No tienes permiso para tomar o liberar este chat.',
  not_holder: 'Solo quien atiende el chat (o un administrador) puede liberarlo.',
  chat_not_taken: 'El chat ya está con el asistente.',
  already_holder: 'Ya estás atendiendo este chat.',
  command_in_progress: 'Hay otra solicitud en curso para este chat. Espera unos segundos.',
  chat_not_linked: 'Esta oportunidad ya no tiene un chat de WhatsApp vinculado.',
  contact_not_found: 'No se encontró el chat de este contacto.',
  chat_commands_unavailable: 'La conexión con el asistente aún no está activa.',
  result_unrecorded: 'No se pudo confirmar el resultado; revisa el estado en unos segundos.',
  network: 'No se pudo enviar la solicitud. Revisa tu conexión e inténtalo de nuevo.',
};

function conflictHolder(state: ChatState): string {
  const command = state.last_command;
  return command?.error_code === 'ownership_conflict' && command.holder_name ? command.holder_name : 'sin cuenta en el CRM';
}

function outcomeMessage(state: ChatState, action: ChatAction, status: CommandStatus, code: string | null): Message | null {
  switch (status) {
    case 'applied': return { text: 'El asistente confirmó el cambio.', tone: 'status' };
    case 'ignored_stale': return { text: 'El estado cambió en el asistente. Se actualizó la vista.', tone: 'status' };
    case 'retryable': return { text: 'El asistente no respondió. Puedes reintentar.', tone: 'alert', retry: action };
    case 'rejected':
      if (code === 'ownership_conflict') return { text: `Otro vendedor atiende este chat: ${conflictHolder(state)}`, tone: 'alert' };
      return { text: 'El asistente rechazó la solicitud. Si se repite, avisa a soporte.', tone: 'alert', code: code ?? 'rejected' };
    default: return null;
  }
}

function describe(state: ChatState, feedback?: ChatFeedback): Message | null {
  if (feedback?.kind === 'refusal') {
    const text = REFUSALS[feedback.error];
    return text
      ? { text, tone: feedback.error === 'result_unrecorded' ? 'status' : 'alert' }
      : { text: 'No se pudo completar la solicitud.', tone: 'alert', code: feedback.error };
  }
  if (feedback) return outcomeMessage(state, feedback.action, feedback.status, feedback.error_code);
  // After a reload, the last unresolved command is still visible.
  const last = state.last_command;
  if (last && (last.status === 'retryable' || last.status === 'rejected')) {
    return outcomeMessage(state, last.type === 'chat.take' ? 'take' : 'release', last.status, last.error_code);
  }
  return null;
}

export function ChatOwnershipControl({ state, sending = false, feedback, onAction }: {
  state: ChatState;
  sending?: boolean;
  feedback?: ChatFeedback;
  onAction: (action: ChatAction) => void;
}) {
  const unavailable = feedback?.kind === 'refusal' && feedback.error === 'chat_commands_unavailable';
  const message = sending ? null : describe(state, feedback);
  const allowed = (action: ChatAction) => !unavailable && (action === 'take' ? state.can_take : state.can_release);
  const retry = message?.retry && allowed(message.retry) ? message.retry : null;
  const holder = state.owner === 'human'
    ? `Atendido por ${state.holder_name ?? 'un vendedor sin cuenta en el CRM'}`
    : 'Asistente (bot)';

  return <section aria-label="Atención del chat" className={`shrink-0 border-b px-4 py-2 text-sm ${state.owner === 'human' ? 'border-success-line bg-success-soft text-success' : 'border-info-line bg-info-soft text-info'}`}>
    <h3 className="sr-only">Atención del chat</h3>
    <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
      <p className="min-w-0 flex-1 text-[13px] [overflow-wrap:anywhere]">Ahora: <span className="font-semibold">{holder}</span></p>
      {(allowed('take') || allowed('release') || retry) && <div className="flex flex-wrap gap-2">
        {retry && <Button size="sm" className="rounded-full" variant="primary" disabled={sending} aria-label={retry === 'take' ? 'Reintentar tomar el chat' : 'Reintentar liberar el chat'} onClick={() => onAction(retry)}>Reintentar</Button>}
        {allowed('take') && retry !== 'take' && <Button size="sm" className="rounded-full" variant="primary" disabled={sending} onClick={() => onAction('take')}>Tomar chat</Button>}
        {allowed('release') && retry !== 'release' && <Button size="sm" className="rounded-full" disabled={sending} onClick={() => onAction('release')}>Liberar chat</Button>}
      </div>}
    </div>
    {sending && <p role="status" className="mt-2 text-xs text-ink-muted">Enviando al asistente…</p>}
    {message && <div role={message.tone} className={`mt-2 text-xs ${message.tone === 'alert' ? 'text-danger' : 'text-ink-muted'}`}>
      <p>{message.text}</p>
      {message.code && <p className="mt-0.5 text-ink-muted">Código: {message.code}</p>}
    </div>}
  </section>;
}

/**
 * Key by opportunity ID, or by conversation ID for a handed-off conversation without an opportunity.
 * Renders `fallback` when there is no chat: no WhatsApp lead link, or no open handoff to attend.
 */
export function ChatOwnershipSection({ supabase, opportunityId, conversationId, contactId, fallback = null, renderContent = content => content, handoffControls = false, onCommand }: ChatKey & {
  supabase: ReturnType<typeof createClient>;
  fallback?: ReactNode;
  /** Compose the independent history even while ownership is loading or unavailable. */
  renderContent?: (control: ReactNode) => ReactNode;
  /** 1.2d: show «Atender» / «Cerrar contingencia» for the chat's open handoff. */
  handoffControls?: boolean;
  /** Called after any command was answered, so views listing this chat can re-read it. */
  onCommand?: () => void;
}) {
  const [state, setState] = useState<ChatState | null | undefined>(undefined);
  const [loadError, setLoadError] = useState('');
  const [sending, setSending] = useState(false);
  const [feedback, setFeedback] = useState<ChatFeedback | undefined>(undefined);
  const [handoffSending, setHandoffSending] = useState(false);
  const [handoffFeedback, setHandoffFeedback] = useState<HandoffFeedback | undefined>(undefined);
  const [reloadKey, setReloadKey] = useState(0);
  // Set when a command finished; only the re-read after it ends that command's sending state, so a
  // background refresh, or the re-read after the other kind of command, never re-enables it early.
  const chatDone = useRef(false);
  const handoffDone = useRef(false);

  // Ownership also changes outside this view (bot, ClickUp, 2-hour window): keep re-reading.
  useEffect(() => watchChatState(() => setReloadKey((key) => key + 1)), []);

  useEffect(() => {
    let active = true;
    void (async () => {
      const { data, error } = contactId !== undefined
        ? await supabase.rpc('whatsapp_contact_inbox_chat_state', { p_contact_id: contactId })
        : opportunityId
        ? await supabase.rpc('whatsapp_chat_state', { p_opportunity_id: opportunityId })
        : await supabase.rpc('whatsapp_conversation_chat_state', { p_conversation_id: conversationId });
      if (!active) return;
      if (chatDone.current) { chatDone.current = false; setSending(false); }
      if (handoffDone.current) { handoffDone.current = false; setHandoffSending(false); }
      if (error) {
        // Keep the last confirmed state on a failed refresh; the first load falls back.
        setLoadError('No se pudo cargar el estado del chat.');
        setState((current) => current ?? null);
        return;
      }
      setLoadError('');
      setState((data as ChatState | null) ?? null);
    })();
    return () => { active = false; };
  }, [supabase, opportunityId, conversationId, contactId, reloadKey]);

  const chatKey: ChatKey = contactId !== undefined ? { contactId } : opportunityId ? { opportunityId } : { conversationId: conversationId as string };
  const finish = (done: typeof chatDone) => {
    done.current = true;
    setReloadKey((key) => key + 1);
    onCommand?.();
  };

  // Never optimistic: the view changes only after the route answers and the state is re-read.
  const run = async (action: ChatAction) => {
    setSending(true);
    setFeedback(undefined);
    let next: ChatFeedback;
    try {
      const response = await fetch('/api/integrations/whatsapp/chat', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, cache: 'no-store',
        body: JSON.stringify({ ...chatRequest(chatKey), action }),
      });
      const body = await response.json().catch(() => null) as Record<string, unknown> | null;
      if (body && typeof body.status === 'string') {
        // 1.2d: an applied take also acknowledges the handoff after the response; the re-read shows it.
        next = { kind: 'outcome', action, status: body.status as CommandStatus, error_code: typeof body.error_code === 'string' ? body.error_code : null };
      } else {
        const error = body && typeof body.error === 'string' ? body.error : 'command_failed';
        next = { kind: 'refusal', action, error: contactId !== undefined && error === 'chat_not_linked' ? 'contact_not_found' : error };
      }
    } catch {
      next = { kind: 'refusal', action, error: 'network' };
    }
    setFeedback(next);
    finish(chatDone);
  };

  const runHandoff = async (action: HandoffAction) => {
    setHandoffSending(true);
    setHandoffFeedback(undefined);
    let next: HandoffFeedback;
    try {
      const response = await fetch('/api/integrations/whatsapp/handoff', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, cache: 'no-store',
        body: JSON.stringify({ ...chatRequest(chatKey), action }),
      });
      const body = await response.json().catch(() => null) as Record<string, unknown> | null;
      next = body && typeof body.status === 'string'
        ? { kind: 'outcome', action, status: body.status, error_code: typeof body.error_code === 'string' ? body.error_code : null }
        : { kind: 'refusal', action, error: body && typeof body.error === 'string' ? body.error : 'command_failed' };
    } catch {
      next = { kind: 'refusal', action, error: 'network' };
    }
    setHandoffFeedback(next);
    finish(handoffDone);
  };
  const handoff = handoffControls && state?.can_manage_handoff ? state.handoff ?? null : null;

  // Only a successful null response proves the chat is unlinked. A transient
  // ownership failure must not remove the independently fetched message history.
  if (state === null && !loadError) return <>{fallback}</>;
  return <>{renderContent(<>
    {loadError && <p role="alert" className="px-4 py-2 text-xs text-danger">{loadError}</p>}
    {state && <ChatOwnershipControl state={state} sending={sending} feedback={feedback} onAction={(action) => void run(action)} />}
    {state && contactId === undefined && handoffControls && <HandoffControl handoff={handoff} sending={handoffSending} feedback={handoffFeedback} onAction={(action) => void runHandoff(action)} />}
  </>)}</>;
}
