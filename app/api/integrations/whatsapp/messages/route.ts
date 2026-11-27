import { createClient } from '../../../../../lib/supabase/server';
import { parseChatActionTarget, sendCrmEvent } from '../../../../../lib/integrations/whatsapp/crm-sender';
import { crmCommandsConfig } from '../../../../../lib/integrations/whatsapp/server';
import { mapMessageSendResult } from '../../../../../lib/integrations/whatsapp/message-send';

// Revision 1.3 uses the contact once known; otherwise the opportunity or conversation still applies.
// The exact bytes are prepared and stored once; a retry with the same client_message_id
// resends those bytes, so the bot dedupes by event_id and never sends twice.
export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
const UUID = /^[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;
const refused: Record<string, number> = {
  forbidden: 403, chat_not_linked: 404, invalid_text: 400, invalid_client_message_id: 400, client_message_id_conflict: 409, ownership_conflict: 409,
};
const failure = (status: number, error: string) => Response.json({ error }, { status, headers: { 'Cache-Control': 'no-store' } });

export async function POST(request: Request) {
  const config = crmCommandsConfig();
  if (!config) return failure(503, 'chat_commands_unavailable');
  let input: unknown;
  try { input = await request.json(); } catch { return failure(400, 'invalid_request'); }
  const fields = (input && typeof input === 'object' ? input : {}) as Record<string, unknown>;
  const target = parseChatActionTarget(fields);
  const { client_message_id: clientMessageId, text } = fields;
  if (!target || typeof clientMessageId !== 'string' || !UUID.test(clientMessageId) || typeof text !== 'string') return failure(400, 'invalid_request');

  const supabase = await createClient();
  const args = { p_client_message_id: clientMessageId, p_text: text };
  const { data, error } = 'contactId' in target
    ? await supabase.rpc('whatsapp_contact_message_send_prepare', { p_contact_id: target.contactId, ...args })
    : 'opportunityId' in target
      ? await supabase.rpc('whatsapp_message_send_prepare', { p_opportunity_id: target.opportunityId, ...args })
      : await supabase.rpc('whatsapp_conversation_message_send_prepare', { p_conversation_id: target.conversationId, ...args });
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
