import type { SendResult } from './crm-sender';

export type MessageSendReply =
  | { status: 200; body: { result: 'sent'; message_id: string; ownership_version: number | null } }
  | { status: 409 | 502 | 503; body: { error: 'ownership_conflict' | 'send_rejected' | 'receiver_unavailable' } };

// Maps the bot's answer to the only shapes the browser sees. Anything that does not prove
// "sent" is a failure; an unknown outcome is reported as retryable because the same
// client_message_id resends the same bytes and the bot dedupes by event_id.
export function mapMessageSendResult(sent: SendResult, eventId: string): MessageSendReply {
  const r = sent.response;
  if (sent.httpStatus === 200 && r && r.result === 'sent' && r.event_id === eventId && typeof r.message_id === 'string' && r.message_id) {
    return { status: 200, body: { result: 'sent', message_id: r.message_id, ownership_version: Number.isInteger(r.ownership_version) ? r.ownership_version as number : null } };
  }
  if (sent.httpStatus === 409 && r?.error === 'ownership_conflict') return { status: 409, body: { error: 'ownership_conflict' } };
  if (sent.httpStatus === null || sent.httpStatus === 503 || sent.httpStatus === 200) return { status: 503, body: { error: 'receiver_unavailable' } };
  return { status: 502, body: { error: 'send_rejected' } };
}
