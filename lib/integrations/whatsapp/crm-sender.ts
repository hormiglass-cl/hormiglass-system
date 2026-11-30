import 'server-only';
import { createHmac } from 'node:crypto';

// CRM -> bot sender for revision 1.2b (chat.take / chat.release), message.send and (1.2d) handoff closure. Pure and injectable:
// the route supplies the exact body bytes stored in the outbox.
export const MAX_RESPONSE_BYTES = 8192;
const MAX_ATTEMPTS = 3;
const BACKOFF_MS = [250, 750];
export const TIMEOUT_MS = 10000;

export type CrmEventsConfig = { url: string; secret: string };
export type SendResult = { httpStatus: number | null; response: Record<string, unknown> | null; attempts: number };
export type SendDeps = { fetch?: typeof fetch; now?: () => number; sleep?: (ms: number) => Promise<void> };

const UUID = /^[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;
// Same format the receiver accepts for the bot's conversation_id.
const CONVERSATION_ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;

/** The chat a CRM command targets: its linked opportunity or, without one, the bot's conversation. */
export type ChatTarget = { opportunityId: string } | { conversationId: string };

// Exactly one of opportunity_id (a UUID) or conversation_id; both or neither is invalid.
export function parseChatTarget(input: Record<string, unknown>): ChatTarget | null {
  const { opportunity_id: opportunityId, conversation_id: conversationId } = input;
  if (conversationId === undefined) return typeof opportunityId === 'string' && UUID.test(opportunityId) ? { opportunityId } : null;
  if (opportunityId === undefined && typeof conversationId === 'string' && CONVERSATION_ID.test(conversationId)) return { conversationId };
  return null;
}

/** Contact identity applies to chat actions and messages, not handoff closure. */
export function parseChatActionTarget(input: Record<string, unknown>): ChatTarget | { contactId: string } | null {
  const { contact_id: contactId, opportunity_id, conversation_id } = input;
  if (contactId === undefined) return parseChatTarget(input);
  return opportunity_id === undefined && conversation_id === undefined &&
    typeof contactId === 'string' && CONVERSATION_ID.test(contactId) ? { contactId } : null;
}

/** 1.2d closure of a chat's open handoff: «Atender» (acknowledge) or «Cerrar contingencia» (resolve). */
export type HandoffAction = 'acknowledge' | 'resolve';
export const HANDOFF_EVENT_TYPES: Record<HandoffAction, 'handoff.acknowledged' | 'handoff.resolved'> = {
  acknowledge: 'handoff.acknowledged', resolve: 'handoff.resolved',
};

/** The user-session RPC that prepares (or reuses) the outbox event closing a chat target's open handoff. */
export function handoffCommandRpc(target: ChatTarget, action: HandoffAction) {
  const type = HANDOFF_EVENT_TYPES[action];
  return 'opportunityId' in target
    ? { name: 'whatsapp_handoff_command', args: { p_opportunity_id: target.opportunityId, p_type: type } }
    : { name: 'whatsapp_conversation_handoff_command', args: { p_conversation_id: target.conversationId, p_type: type } };
}

/** Only the handoff endpoint accepts a linked card's explicit episode and sale together. */
export function handoffRequestRpc(fields: Record<string, unknown>) {
  const { action, expected_handoff_id: expected, opportunity_id: opportunity, conversation_id: episode, contact_id: contact } = fields;
  if (action !== 'acknowledge' && action !== 'resolve') return null;
  if (opportunity !== undefined && episode !== undefined) {
    if (contact !== undefined || typeof opportunity !== 'string' || !UUID.test(opportunity) ||
      typeof episode !== 'string' || !CONVERSATION_ID.test(episode) ||
      typeof expected !== 'string' || !CONVERSATION_ID.test(expected)) return null;
    return { name: 'whatsapp_episode_handoff_command', args: { p_opportunity_id: opportunity, p_conversation_id: episode,
      p_type: HANDOFF_EVENT_TYPES[action], p_expected_handoff_id: expected } };
  }
  const target = parseChatTarget(fields);
  if (!target) return null;
  const rpc = handoffCommandRpc(target, action);
  if (expected === undefined) return rpc;
  if (typeof expected !== 'string' || !CONVERSATION_ID.test(expected)) return null;
  return { name: rpc.name, args: { ...rpc.args, p_expected_handoff_id: expected } };
}

// Off unless both values are valid; the outbound secret must differ from the inbound one.
export function parseCrmEventsConfig(env: Record<string, string | undefined>): CrmEventsConfig | null {
  const raw = env.WHATSAPP_CRM_EVENTS_URL; const secret = env.WHATSAPP_CRM_EVENTS_SECRET;
  if (!raw || !secret || secret.trim().length < 32 || secret === env.WHATSAPP_EVENTS_HMAC_SECRET) return null;
  let parsed: URL;
  try { parsed = new URL(raw); } catch { return null; }
  if (parsed.username || parsed.password) return null;
  // Plain HTTP only for a bot running on this machine during local testing.
  const local = parsed.protocol === 'http:' && ['127.0.0.1', 'localhost'].includes(parsed.hostname);
  if (parsed.protocol !== 'https:' && !local) return null;
  return { url: raw, secret };
}

// Canonical bytes: ASCII unix-seconds + one ASCII '.' + the unmodified body bytes.
export function signCrmEvent(secret: string, timestamp: string, body: string): string {
  return `v1=${createHmac('sha256', secret).update(`${timestamp}.`, 'ascii').update(Buffer.from(body, 'utf8')).digest('hex')}`;
}

// Reads at most `limit` bytes; returns null when the body is larger, missing or not a JSON object.
export async function readBoundedJson(
  response: Response, limit = MAX_RESPONSE_BYTES, decode?: (bytes: Buffer) => unknown,
): Promise<Record<string, unknown> | null> {
  const reader = response.body?.getReader();
  if (!reader) return null;
  const chunks: Uint8Array[] = []; let length = 0;
  while (true) {
    const { value, done } = await reader.read(); if (done) break;
    length += value.byteLength;
    if (length > limit) { await reader.cancel(); return null; }
    chunks.push(value);
  }
  try {
    const bytes = Buffer.concat(chunks);
    const parsed: unknown = decode ? decode(bytes) : JSON.parse(bytes.toString('utf8'));
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed as Record<string, unknown> : null;
  } catch { return null; }
}

// Up to 3 attempts; backoff only on 503 or network errors. Every attempt signs the identical
// body with a fresh timestamp. Any other HTTP status stops and is returned to the caller.
// A failure while reading the reply counts as a network error; the bot dedupes by event_id.
export async function sendCrmEvent(input: CrmEventsConfig & { body: string }, deps: SendDeps = {}): Promise<SendResult> {
  const doFetch = deps.fetch ?? fetch;
  const now = deps.now ?? Date.now;
  const sleep = deps.sleep ?? (ms => new Promise<void>(resolve => setTimeout(resolve, ms)));
  let last: SendResult = { httpStatus: null, response: null, attempts: 0 };
  for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
    const timestamp = String(Math.floor(now() / 1000));
    try {
      const response = await doFetch(input.url, {
        method: 'POST', redirect: 'error', cache: 'no-store', signal: AbortSignal.timeout(TIMEOUT_MS),
        headers: { 'Content-Type': 'application/json', 'X-CRM-Timestamp': timestamp, 'X-CRM-Signature': signCrmEvent(input.secret, timestamp, input.body) },
        body: input.body,
      });
      last = { httpStatus: response.status, response: await readBoundedJson(response), attempts: attempt };
      if (response.status !== 503) return last;
    } catch {
      last = { httpStatus: null, response: null, attempts: attempt };
    }
    if (attempt < MAX_ATTEMPTS) await sleep(BACKOFF_MS[attempt - 1]);
  }
  return last;
}
