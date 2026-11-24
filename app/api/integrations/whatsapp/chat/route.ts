import { createClient } from '../../../../../lib/supabase/server';
import { handoffCommandRpc, parseChatTarget, sendCrmEvent } from '../../../../../lib/integrations/whatsapp/crm-sender';
import { crmCommandsConfig, recordCommandResult } from '../../../../../lib/integrations/whatsapp/server';

// Revision 1.2b: a seller or admin takes/releases the WhatsApp chat of an opportunity, or (1.2d)
// of a handed-off conversation without one, keyed by its conversation_id.
// The CRM state changes only after the bot confirms; the outbox row holds the exact bytes.
// 1.2d: recording an applied chat.take queues the open handoff's acknowledgement while it is still
// notified; it is sent here through the handoff command, and its outcome is reported alongside.
export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
const refused: Record<string, number> = {
  forbidden: 403, not_holder: 403, chat_not_linked: 404, invalid_command: 400,
  chat_not_taken: 409, already_holder: 409, command_in_progress: 409,
};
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
  let acknowledgement: { status: string; error_code: string | null } | undefined;
  if (outcome.type === 'chat.take' && outcome.status === 'applied') {
    // A refusal (no open handoff, already acknowledged, in progress) means there is nothing to send now.
    const rpc = handoffCommandRpc(target, 'acknowledge');
    const { data: queued, error: refusal } = await supabase.rpc(rpc.name, rpc.args);
    if (!refusal && queued && typeof queued.event_id === 'string' && typeof queued.body === 'string') {
      const recorded = await recordCommandResult(config, queued.event_id,
        await sendCrmEvent({ url: config.bot.url, secret: config.bot.secret, body: queued.body }));
      acknowledgement = recorded ? { status: recorded.status, error_code: recorded.error_code } : { status: 'unrecorded', error_code: null };
    }
  }
  return Response.json(acknowledgement ? { ...outcome, acknowledgement } : outcome, { headers: { 'Cache-Control': 'no-store' } });
}
