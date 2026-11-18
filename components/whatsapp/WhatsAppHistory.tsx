'use client';

import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { createClient } from '../../lib/supabase/client';
import { shouldStickToBottom, toChatMessages, type WhatsAppHistoryRecord } from '../../lib/whatsapp/history';
import { watchChatState } from '../../lib/whatsapp/chat-refresh';
import { ChatThread } from './ChatPrimitives';

/** The opportunity's WhatsApp conversation, in sent order, with who wrote each message. */
export function WhatsAppHistory({ messages }: { messages: WhatsAppHistoryRecord[] }) {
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
  return <section aria-label="Historial de WhatsApp" className="rounded-control border border-line bg-surface text-sm text-ink">
    <h3 className="border-b border-line-subtle px-3 py-2.5 font-semibold">Historial de WhatsApp</h3>
    {messages.length === 0
      ? <p className="px-3 py-4 text-xs text-ink-muted">Aún no hay mensajes de WhatsApp en esta oportunidad.</p>
      : <div ref={scroller} onScroll={(e) => { const el = e.currentTarget; readerDistance.current = el.scrollHeight - el.scrollTop - el.clientHeight; }} className="max-h-[60dvh] overflow-y-auto bg-app"><ChatThread label="Historial de WhatsApp" messages={toChatMessages(messages)} /></div>}
  </section>;
}

/** Key by opportunity ID. Renders nothing when the opportunity has no WhatsApp lead link. */
export function WhatsAppHistorySection({ supabase, opportunityId }: {
  supabase: ReturnType<typeof createClient>;
  opportunityId: string;
}) {
  const [messages, setMessages] = useState<WhatsAppHistoryRecord[] | null | undefined>(undefined);
  const [loadError, setLoadError] = useState('');
  const [reloadKey, setReloadKey] = useState(0);

  // New messages arrive from the bot while the opportunity is open: keep re-reading.
  useEffect(() => watchChatState(() => setReloadKey((key) => key + 1)), []);

  useEffect(() => {
    let active = true;
    void (async () => {
      const { data, error } = await supabase.rpc('whatsapp_opportunity_messages', { p_opportunity_id: opportunityId });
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
  }, [supabase, opportunityId, reloadKey]);

  if (messages === undefined) return null;
  if (messages === null) return loadError ? <p role="alert" className="text-xs text-danger">{loadError}</p> : null;
  return <>
    {loadError && <p role="alert" className="text-xs text-danger">{loadError}</p>}
    <WhatsAppHistory messages={messages} />
  </>;
}
