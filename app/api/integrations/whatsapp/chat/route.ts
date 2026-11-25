import { after } from 'next/server';
import { createClient } from '../../../../../lib/supabase/server';
import { handoffCommandRpc, parseChatTarget, sendCrmEvent, type ChatTarget } from '../../../../../lib/integrations/whatsapp/crm-sender';
import { crmCommandsConfig, recordCommandResult } from '../../../../../lib/integrations/whatsapp/server';

// Revision 1.2b: a seller or admin takes/releases the WhatsApp chat of an opportunity, or (1.2d)
// of a handed-off conversation without one, keyed by its conversation_id.
// The CRM state changes only after the bot confirms; the outbox row holds the exact bytes.
// 1.2d: recording an applied chat.take queues the open handoff's acknowledgement while it is still
// notified. It is sent after the response (the take never waits for it); views learn the new handoff
// state from their re-read. A failed send stays queued and the next «Atender» resends its bytes.
export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
const refused: Record<string, number> = {
  forbidden: 403, not_holder: 403, chat_not_linked: 404, invalid_command: 400,
  chat_not_taken: 409, already_holder: 409, command_in_progress: 409,
};
// Refusals that only mean there is nothing to acknowledge now.
const nothingToAcknowledge = new Set(['no_open_handoff', 'already_acknowledged']);
const ACK_LOG = 'WhatsApp handoff acknowledgement after chat.take';

// Sends the acknowledgement queued by an applied take. Logs ids, statuses and codes only.
async function sendQueuedAcknowledgement(supabase: Awaited<ReturnType<typeof createClient>>,
  config: NonNullable<ReturnType<typeof crmCommandsConfig>>, target: ChatTarget, takeEventId: string) {
  try {
    const rpc = handoffCommandRpc(target, 'acknowledge');
    const { data, error } = await supabase.rpc(rpc.name, rpc.args);
    if (error) {
      const code = error.code === 'P0001' && /^[a-z_]{1,64}$/.test(error.message) ? error.message : 'acknowledgement_failed';
      if (!nothingToAcknowledge.has(code)) console.error(ACK_LOG, { take_event_id: takeEventId, error_code: code });
      return;
    }
    if (!data || typeof data.event_id !== 'string' || typeof data.body !== 'string') {
      console.error(ACK_LOG, { take_event_id: takeEventId, error_code: 'acknowledgement_failed' });
      return;
    }
    const recorded = await recordCommandResult(config, data.event_id,
      await sendCrmEvent({ url: config.bot.url, secret: config.bot.secret, body: data.body }));
    if (!recorded) console.error(ACK_LOG, { take_event_id: takeEventId, event_id: data.event_id, error_code: 'result_unrecorded' });
    else if (recorded.status !== 'applied') {
      console.error(ACK_LOG, { take_event_id: takeEventId, event_id: data.event_id, status: recorded.status, error_code: recorded.error_code });
    }
  } catch {
    console.error(ACK_LOG, { take_event_id: takeEventId, error_code: 'acknowledgement_failed' });
  }
}
const failure = (status: number, error: string) => Response.json({ error }, { status, headers: { 'Cache-Control': 'no-store' } });

export async function POST(request: Request) {
  const config = crmCommandsConfig();
  if (!config) return failure(503, 'chat_commands_unavailable');
  let input: unknown;
  try { input = await request.json(); } catch { return failure(400, 'invalid_request'); }
  const fields = (input && typeof input === 'object' ? input : {}) as Record<string, unknown>;
  const target = parseChatTarget(fields);
  const { action } = fields;
  if (!target || (action !== 'take' && action !== 'release')) return failure(400, 'invalid_request');

  const supabase = await createClient();
  const { data, error } = 'opportunityId' in target
    ? await supabase.rpc('whatsapp_chat_command', { p_opportunity_id: target.opportunityId, p_type: `chat.${action}` })
    : await supabase.rpc('whatsapp_conversation_chat_command', { p_conversation_id: target.conversationId, p_type: `chat.${action}` });
  if (error) {
    // 42501: no session (anon has no EXECUTE grant).
    const code = error.code === '42501' ? 'forbidden' : error.code === 'P0001' && Object.hasOwn(refused, error.message) ? error.message : null;
    return code ? failure(refused[code], code) : failure(500, 'command_failed');
  }
  if (!data || typeof data.event_id !== 'string' || typeof data.body !== 'string') return failure(500, 'command_failed');

  const sent = await sendCrmEvent({ url: config.bot.url, secret: config.bot.secret, body: data.body });
  const outcome = await recordCommandResult(config, data.event_id, sent);
  // The row stays `sending`; after 60 seconds a new click resends the same bytes.
  if (!outcome) return failure(503, 'result_unrecorded');
  if (outcome.type === 'chat.take' && outcome.status === 'applied') {
    const takeEventId = data.event_id;
    after(() => sendQueuedAcknowledgement(supabase, config, target, takeEventId));
  }
  return Response.json(outcome, { headers: { 'Cache-Control': 'no-store' } });
}
