'use client';

import { useState } from 'react';
import { chatRequest, type ChatKey } from '../../lib/whatsapp/conversations';
import type { WhatsAppHistoryRecord } from '../../lib/whatsapp/history';
import { Button } from '../ui/crm';

const MAX_LENGTH = 4096;
const ERRORS: Record<string, string> = {
  ownership_conflict: 'Otro vendedor atiende este chat. No se envió el mensaje.',
  receiver_unavailable: 'No se pudo confirmar el envío. Puedes reintentar: no se duplicará.',
  forbidden: 'No tienes permiso para escribir en este chat.',
  chat_not_linked: 'Esta oportunidad ya no tiene un chat de WhatsApp vinculado.',
  chat_commands_unavailable: 'La conexión con el asistente aún no está activa.',
  network: 'No se pudo enviar. Revisa tu conexión e inténtalo de nuevo.',
};

const CONVERSATION_NOT_LINKED = 'Esta conversación ya no tiene una derivación abierta.';

/**
 * Sends plain text to the linked opportunity's chat or, without one, to the conversation's chat. The same
 * client message ID is reused until the send succeeds, so a retry never duplicates.
 */
export function ChatComposer({ opportunityId, conversationId, contactId, sellerName, onSent }: ChatKey & { sellerName?: string | null; onSent?: (message: WhatsAppHistoryRecord) => void }) {
  const [text, setText] = useState('');
  const [sending, setSending] = useState(false);
  const [error, setError] = useState('');
  const [pendingId, setPendingId] = useState<string | null>(null);
  const empty = text.trim().length === 0;

  async function send() {
    if (empty || sending || text.length > MAX_LENGTH) return;
    const clientMessageId = pendingId ?? crypto.randomUUID();
    setPendingId(clientMessageId);
    setSending(true);
    setError('');
    try {
      const response = await fetch('/api/integrations/whatsapp/messages', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, cache: 'no-store',
        body: JSON.stringify({ ...chatRequest(contactId !== undefined ? { contactId } : opportunityId ? { opportunityId } : { conversationId: conversationId as string }), client_message_id: clientMessageId, text }),
      });
      const body = await response.json().catch(() => null) as Record<string, unknown> | null;
      if (response.ok && body?.result === 'sent') {
        const sentText = text;
        setText('');
        setPendingId(null);
        onSent?.({ message_id: body.message_id as string, direction: 'outbound', sender: 'seller', text: sentText, sent_at: new Date().toISOString(), crm_seller_id: null, seller_name: sellerName ?? null });
      } else {
        const code = body && typeof body.error === 'string' ? body.error : 'send_failed';
        // A refused text can be edited: a new text needs a new client message ID.
        if (code === 'client_message_id_conflict') setPendingId(null);
        const notLinked = contactId !== undefined ? 'No se encontró el chat de este contacto.' : opportunityId ? ERRORS.chat_not_linked : CONVERSATION_NOT_LINKED;
        setError((code === 'chat_not_linked' ? notLinked : ERRORS[code]) ?? 'No se pudo enviar el mensaje.');
      }
    } catch {
      setError(ERRORS.network);
    }
    setSending(false);
  }

  return <form aria-label="Responder por WhatsApp" className="shrink-0 border-t border-line px-3 py-2" onSubmit={event => { event.preventDefault(); void send(); }}>
    <label className="sr-only" htmlFor="whatsapp-composer">Mensaje de WhatsApp</label>
    <div className="flex items-end gap-2">
      <textarea id="whatsapp-composer" rows={2} maxLength={MAX_LENGTH} value={text} disabled={sending}
        onChange={event => { setText(event.target.value); if (pendingId && !sending) setPendingId(null); }}
        className="min-h-[44px] flex-1 resize-none rounded-control border border-line bg-surface px-3 py-2 text-sm text-ink" placeholder="Escribe un mensaje al cliente" />
      <Button type="submit" size="sm" variant="primary" disabled={empty || sending}>{sending ? 'Enviando…' : 'Enviar'}</Button>
    </div>
    {error && <p role="alert" className="mt-1 text-xs text-danger">{error}</p>}
  </form>;
}
