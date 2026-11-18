import { createClient } from '../../../../../lib/supabase/server';
import { sendCrmEvent } from '../../../../../lib/integrations/whatsapp/crm-sender';
import { crmCommandsConfig } from '../../../../../lib/integrations/whatsapp/server';
import { mapMessageSendResult } from '../../../../../lib/integrations/whatsapp/message-send';

// Revision 1.2: a seller sends a text to the customer's WhatsApp (`message.send`).
// The exact bytes are prepared and stored once; a retry with the same client_message_id
// resends those bytes, so the bot dedupes by event_id and never sends twice.
export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
const UUID = /^[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;
const refused: Record<string, number> = {
  forbidden: 403, chat_not_linked: 404, invalid_text: 400, invalid_client_message_id: 400, client_message_id_conflict: 409,
};
const failure = (status: number, error: string) => Response.json({ error }, { status, headers: { 'Cache-Control': 'no-store' } });

export async function POST(request: Request) {
  const config = crmCommandsConfig();
  if (!config) return failure(503, 'chat_commands_unavailable');
  let input: unknown;
  try { input = await request.json(); } catch { return failure(400, 'invalid_request'); }
  const { opportunity_id: opportunityId, client_message_id: clientMessageId, text } = (input && typeof input === 'object' ? input : {}) as Record<string, unknown>;
  if (typeof opportunityId !== 'string' || !UUID.test(opportunityId) || typeof clientMessageId !== 'string' || !UUID.test(clientMessageId) || typeof text !== 'string') return failure(400, 'invalid_request');

  const supabase = await createClient();
  const { data, error } = await supabase.rpc('whatsapp_message_send_prepare', { p_opportunity_id: opportunityId, p_client_message_id: clientMessageId, p_text: text });
  if (error) {
    // 42501: no session (anon has no EXECUTE grant).
    const code = error.code === '42501' ? 'forbidden' : error.code === 'P0001' && Object.hasOwn(refused, error.message) ? error.message : null;
    return code ? failure(refused[code], code) : failure(500, 'send_failed');
  }
  if (!data || typeof data.event_id !== 'string' || typeof data.body !== 'string') return failure(500, 'send_failed');

  const sent = await sendCrmEvent({ url: config.bot.url, secret: config.bot.secret, body: data.body });
  const mapped = mapMessageSendResult(sent, data.event_id);
  return Response.json(mapped.body, { status: mapped.status, headers: { 'Cache-Control': 'no-store' } });
}
