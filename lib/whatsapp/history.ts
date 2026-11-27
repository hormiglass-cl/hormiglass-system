import type { ChatMessage } from './types';

/** One stored `message.new`, as returned by the `whatsapp_opportunity_messages` RPC (already in sent order). */
export type WhatsAppHistoryRecord = {
  message_id: string;
  direction: 'inbound' | 'outbound' | string;
  sender: 'customer' | 'bot' | 'seller' | 'system' | string;
  text: string | null;
  sent_at: string;
  crm_seller_id: string | null;
  seller_name: string | null;
};

export type ContactHistoryEntry = (WhatsAppHistoryRecord & { kind: 'message'; conversation_id: string }) | {
  kind: 'closed_lead'; conversation_id: string; lead_id: string; outcome: 'won' | 'lost'; closed_at: string;
  title: string | null; requirement: string | null;
};

const kinds: Record<string, ChatMessage['kind']> = { customer: 'customer', bot: 'assistant', seller: 'seller', system: 'event' };

/** Maps stored messages to the chat thread. Sellers show their own name, never "Tú". */
export function toChatMessages(records: WhatsAppHistoryRecord[]): ChatMessage[] {
  return records.map((record) => {
    const kind = kinds[record.sender] ?? 'event';
    return {
      id: record.message_id,
      kind,
      text: record.text ?? '',
      at: Date.parse(record.sent_at),
      ...(kind === 'seller' ? { author: record.seller_name ?? 'Vendedor' } : {}),
    };
  });
}

/** Contact entries retain RPC order across episodes and entry types. */
export function contactTimeline(entries: ContactHistoryEntry[], pending: WhatsAppHistoryRecord[]): ChatMessage[] {
  return [
    ...entries.map((entry): ChatMessage => entry.kind === 'message'
      ? { ...toChatMessages([entry])[0], id: JSON.stringify(['message', entry.conversation_id, entry.message_id]) }
      : {
        id: JSON.stringify(['closed_lead', entry.conversation_id, entry.lead_id]),
        kind: 'event', at: Date.parse(entry.closed_at),
        text: [entry.outcome === 'won' ? 'Ganada' : 'Perdida', entry.title, entry.requirement].filter(Boolean).join('\n'),
      }),
    ...toChatMessages(waitingContactEchoes(entries, pending)).map(message => ({ ...message, id: `pending:${message.id}` })),
  ];
}

/** An inbound message or bot message cannot confirm a seller's optimistic send. */
export function waitingContactEchoes(entries: ContactHistoryEntry[], pending: WhatsAppHistoryRecord[]) {
  const echoed = new Set(entries.flatMap(entry => entry.kind === 'message' && entry.direction === 'outbound' && entry.sender === 'seller' ? [entry.message_id] : []));
  return pending.filter(message => !echoed.has(message.message_id));
}

/** Pixels from the end that still count as "reading the latest messages". */
const NEAR_BOTTOM_PX = 80;

/**
 * Whether the history should scroll to the newest message: always on the first load, and on new
 * messages only when the reader is already at the end (never pull a reader away from older ones).
 */
export function shouldStickToBottom({ previousCount, count, distanceFromBottom }: {
  previousCount: number; count: number; distanceFromBottom: number;
}): boolean {
  if (previousCount === 0) return count > 0;
  return count > previousCount && distanceFromBottom <= NEAR_BOTTOM_PX;
}

/** How long a sent message is re-read quickly while waiting for the bot's `message.new`. */
export const CONFIRMATION_WINDOW_MS = 120_000;

/**
 * Stored messages plus the ones the bot accepted but has not echoed yet. A pending message
 * disappears from this list the moment the stored copy with the same `message_id` arrives.
 */
export function mergePending(stored: WhatsAppHistoryRecord[], pending: WhatsAppHistoryRecord[]): WhatsAppHistoryRecord[] {
  const known = new Set(stored.map((record) => record.message_id));
  const waiting = pending.filter((record) => !known.has(record.message_id));
  return waiting.length ? [...stored, ...waiting] : stored;
}

/** True while some pending message is unconfirmed and still inside the confirmation window. */
export function awaitsConfirmation(stored: WhatsAppHistoryRecord[], pending: WhatsAppHistoryRecord[], now: number): boolean {
  const known = new Set(stored.map((record) => record.message_id));
  return pending.some((record) => !known.has(record.message_id) && now - Date.parse(record.sent_at) < CONFIRMATION_WINDOW_MS);
}
