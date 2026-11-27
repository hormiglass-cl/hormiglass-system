'use client';

import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { createClient } from '../../lib/supabase/client';
import { awaitsConfirmation, mergePending, shouldStickToBottom, toChatMessages, type WhatsAppHistoryRecord } from '../../lib/whatsapp/history';
import { watchChatState } from '../../lib/whatsapp/chat-refresh';
import { watchChatSignals } from '../../lib/whatsapp/chat-signal';
import type { ChatMessage } from '../../lib/whatsapp/types';
import type { EpisodeChatKey } from '../../lib/whatsapp/conversations';
import { ChatThread } from './ChatPrimitives';
import styles from './Scrollbars.module.css';

/** The opportunity's WhatsApp conversation, in sent order, with who wrote each message. */
export function WhatsAppHistory({ messages, emptyText }: { messages: WhatsAppHistoryRecord[]; emptyText?: string }) {
  return <WhatsAppThread messages={toChatMessages(messages)} emptyText={emptyText} />;
}

export function WhatsAppThread({ messages, emptyText = 'Aún no hay mensajes de WhatsApp en esta oportunidad.' }: { messages: ChatMessage[]; emptyText?: string }) {
  const scroller = useRef<HTMLDivElement>(null);
  const shown = useRef(0);
  // Where the reader was before new messages grew the list (updated on scroll).
  const readerDistance = useRef(0);
  // Open at the newest message; follow new ones only while the reader is at the end.
  useLayoutEffect(() => {
    const el = scroller.current;
    if (el && shouldStickToBottom({ previousCount: shown.current, count: messages.length, distanceFromBottom: readerDistance.current })) {
      el.scrollTop = el.scrollHeight;
      readerDistance.current = 0;
    }
    shown.current = messages.length;
  }, [messages.length]);
  // The ownership strip can arrive after history or grow with feedback. Keep a
  // reader already at the end anchored when that changes the thread's height.
  useEffect(() => {
    const el = scroller.current;
    if (!el) return;
    const observer = new ResizeObserver(() => {
      if (readerDistance.current <= 32) {
        el.scrollTop = el.scrollHeight;
        readerDistance.current = 0;
      }
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, []);
  return <section aria-label="Historial de WhatsApp" className="flex min-h-0 flex-1 flex-col text-sm text-ink">
    <h3 className="sr-only">Historial de WhatsApp</h3>
    <div ref={scroller} tabIndex={0} role="region" aria-label="Mensajes de WhatsApp" onScroll={(e) => { const el = e.currentTarget; readerDistance.current = el.scrollHeight - el.scrollTop - el.clientHeight; }} className={`${styles.thread} min-h-32 flex-1 overflow-y-auto bg-app`}>
      {messages.length === 0
        ? <p className="px-4 py-4 text-xs text-ink-muted">{emptyText}</p>
        : <ChatThread label="Historial de WhatsApp" messages={messages} />}
    </div>
  </section>;
}

/**
 * Key by opportunity ID, or by conversation ID for a handed-off conversation without an opportunity.
 * Renders nothing when there is no chat to read.
 */
export function WhatsAppHistorySection({ supabase, opportunityId, conversationId, pending = [] }: EpisodeChatKey & {
  supabase: ReturnType<typeof createClient>;
  /** Messages the bot accepted that its `message.new` has not stored yet; shown right away. */
  pending?: WhatsAppHistoryRecord[];
}) {
  const [messages, setMessages] = useState<WhatsAppHistoryRecord[] | null | undefined>(undefined);
  const [loadError, setLoadError] = useState('');
  const [reloadKey, setReloadKey] = useState(0);

  // New messages arrive from the bot while the opportunity is open: keep re-reading.
  useEffect(() => watchChatState(() => setReloadKey((key) => key + 1)), []);
  // The database signals each stored message of this chat: re-read at once instead of waiting for the next poll.
  // Signals are published per opportunity only; a conversation without one relies on polling.
  useEffect(() => opportunityId ? watchChatSignals(supabase, opportunityId, () => setReloadKey((key) => key + 1)) : undefined, [supabase, opportunityId]);

  // A message just sent is confirmed by the bot's echo, which can take a while: re-read often
  // until it shows up (or the confirmation window ends).
  const latest = useRef({ messages, pending });
  useEffect(() => { latest.current = { messages, pending }; });
  useEffect(() => {
    if (pending.length === 0) return;
    const timer = setInterval(() => {
      const { messages: stored, pending: waiting } = latest.current;
      if (stored !== undefined && awaitsConfirmation(stored ?? [], waiting, Date.now())) setReloadKey((key) => key + 1);
    }, 2000);
    return () => clearInterval(timer);
  }, [pending.length]);

  useEffect(() => {
    let active = true;
    void (async () => {
      const { data, error } = opportunityId
        ? await supabase.rpc('whatsapp_opportunity_messages', { p_opportunity_id: opportunityId })
        : await supabase.rpc('whatsapp_conversation_messages', { p_conversation_id: conversationId });
      if (!active) return;
      if (error) {
        // Keep the last history shown on a failed refresh.
        setLoadError('No se pudo cargar el historial de WhatsApp.');
        setMessages((current) => current ?? null);
        return;
      }
      setLoadError('');
      setMessages((data as WhatsAppHistoryRecord[] | null) ?? null);
    })();
    return () => { active = false; };
  }, [supabase, opportunityId, conversationId, reloadKey]);

  if (messages === undefined) return null;
  if (messages === null && pending.length === 0) return loadError ? <p role="alert" className="text-xs text-danger">{loadError}</p> : null;
  return <>
    {loadError && <p role="alert" className="text-xs text-danger">{loadError}</p>}
    <WhatsAppHistory messages={mergePending(messages ?? [], pending)} emptyText={opportunityId ? undefined : 'Aún no hay mensajes de WhatsApp en esta conversación.'} />
  </>;
}
