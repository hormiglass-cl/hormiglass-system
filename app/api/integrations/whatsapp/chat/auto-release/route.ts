import { createClient } from '../../../../../../lib/supabase/server';
import { sendCrmEvent } from '../../../../../../lib/integrations/whatsapp/crm-sender';
import { crmCommandsConfig, recordCommandResult } from '../../../../../../lib/integrations/whatsapp/server';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const failure = (status: number, error: string) => Response.json({ error }, { status, headers: { 'Cache-Control': 'no-store' } });

/**
 * Called after a sale is marked lost or reaches Finalizado/Entregado. The database decides from
 * stored state which seller-held client chats return to the bot and prepares each release as its
 * holder; this route only sends the prepared bytes and records the bot's answer.
 */
export async function POST(request: Request) {
  const config = crmCommandsConfig();
  if (!config) return failure(503, 'chat_commands_unavailable');
  let input: unknown;
  try { input = await request.json(); } catch { return failure(400, 'invalid_request'); }
  const fields = (input && typeof input === 'object' && !Array.isArray(input) ? input : {}) as Record<string, unknown>;
  const opportunityId = fields.opportunity_id;
  if (Object.keys(fields).length !== 1 || typeof opportunityId !== 'string' || !UUID.test(opportunityId)) return failure(400, 'invalid_request');

  const supabase = await createClient();
  const { data, error } = await supabase.rpc('whatsapp_opportunity_auto_release', { p_opportunity_id: opportunityId });
  if (error) {
    const forbidden = error.code === '42501' || (error.code === 'P0001' && error.message === 'forbidden');
    return forbidden ? failure(403, 'forbidden') : failure(500, 'command_failed');
  }
  if (!Array.isArray(data)) return failure(500, 'command_failed');

  const released = [];
  for (const command of data as { event_id?: unknown; body?: unknown }[]) {
    if (typeof command?.event_id !== 'string' || typeof command.body !== 'string') continue;
    const sent = await sendCrmEvent({ url: config.bot.url, secret: config.bot.secret, body: command.body });
    // Unrecorded rows stay `sending`; the holder's «Liberar chat» resends the same bytes later.
    released.push(await recordCommandResult(config, command.event_id, sent) ?? { event_id: command.event_id, error: 'result_unrecorded' });
  }
  return Response.json({ released }, { headers: { 'Cache-Control': 'no-store' } });
}
