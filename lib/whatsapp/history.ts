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
