import { createClient } from '../../../../../lib/supabase/server';
import { handoffRequestRpc, sendCrmEvent } from '../../../../../lib/integrations/whatsapp/crm-sender';
import { crmCommandsConfig, recordCommandResult } from '../../../../../lib/integrations/whatsapp/server';

// 1.2d: the routed seller (no opportunity) or the opportunity's assigned seller, or an admin, acknowledges
// («Atender») or resolves («Cerrar contingencia») the chat's open handoff. Same outbox, signed bytes,
// retries and result recording as chat.take; the handoff state changes only after the bot's 200.
// A linked customer ficha supplies both opportunity_id and conversation_id with expected_handoff_id.
// Legacy single-key bodies remain supported. A stale case returns 409 without dispatch or fallback.
export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
const refused: Record<string, number> = {
  forbidden: 403, chat_not_linked: 404, no_open_handoff: 404, invalid_command: 400,
  already_acknowledged: 409, command_in_progress: 409, handoff_changed: 409,
};
const failure = (status: number, error: string) => Response.json({ error }, { status, headers: { 'Cache-Control': 'no-store' } });

export async function POST(request: Request) {
  const config = crmCommandsConfig();
  if (!config) return failure(503, 'chat_commands_unavailable');
  let input: unknown;
  try { input = await request.json(); } catch { return failure(400, 'invalid_request'); }
  const fields = (input && typeof input === 'object' ? input : {}) as Record<string, unknown>;
  const rpc = handoffRequestRpc(fields);
  if (!rpc) return failure(400, 'invalid_request');

  const supabase = await createClient();
  const { data, error } = await supabase.rpc(rpc.name, rpc.args);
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
  return Response.json(outcome, { headers: { 'Cache-Control': 'no-store' } });
}
