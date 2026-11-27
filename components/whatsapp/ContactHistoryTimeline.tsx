import { useEffect, useRef, useState } from 'react';
import type { createClient } from '../../lib/supabase/client';
import { contactTimeline, CONFIRMATION_WINDOW_MS, waitingContactEchoes, type ContactHistoryEntry, type WhatsAppHistoryRecord } from '../../lib/whatsapp/history';
import { watchChatState } from '../../lib/whatsapp/chat-refresh';
import { WhatsAppThread } from './WhatsAppHistory';

export function ContactHistoryTimeline({ supabase, contactId, pending }: {
  supabase: ReturnType<typeof createClient>;
  contactId: string;
  pending: WhatsAppHistoryRecord[];
}) {
  const [entries, setEntries] = useState<ContactHistoryEntry[] | null>();
  const [error, setError] = useState(false);
  const [revision, setRevision] = useState(0);
  const latest = useRef({ entries, pending });
  useEffect(() => { latest.current = { entries, pending }; }, [entries, pending]);
  useEffect(() => watchChatState(() => setRevision(value => value + 1)), []);
  useEffect(() => {
    if (!pending.length) return;
    const timer = setInterval(() => {
      const { entries: stored, pending: candidates } = latest.current;
      if (waitingContactEchoes(stored ?? [], candidates).some(message => Date.now() - Date.parse(message.sent_at) < CONFIRMATION_WINDOW_MS)) {
        setRevision(value => value + 1);
      }
    }, 2000);
    return () => clearInterval(timer);
  }, [pending.length]);

  useEffect(() => {
    let active = true;
    void (async () => {
      try {
        const { data, error } = await supabase.rpc('whatsapp_contact_history', { p_contact_id: contactId });
        if (error) throw error;
        if (active) {
          setEntries(data as ContactHistoryEntry[] | null);
          setError(false);
        }
      } catch {
        if (active) setError(true);
      }
    })();
    return () => { active = false; };
  }, [supabase, contactId, revision]);

  const emptyText = entries === null ? 'No se encontró el historial de este contacto.' : 'Aún no hay historial de WhatsApp para este contacto.';
  return <>
    {error && <p role="alert" className="px-4 py-2 text-xs text-danger">No se pudo cargar el historial de WhatsApp.</p>}
    {(entries !== undefined || pending.length > 0) && <WhatsAppThread messages={contactTimeline(entries ?? [], pending)} emptyText={emptyText} />}
  </>;
}
