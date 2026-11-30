import { createClient } from '../../../../../lib/supabase/server';
import { sendCrmEvent } from '../../../../../lib/integrations/whatsapp/crm-sender';
import { parseContactOpportunityRequest, type LinkNotice } from '../../../../../lib/integrations/whatsapp/contact-opportunity';
import { crmCommandsConfig, recordCommandResult } from '../../../../../lib/integrations/whatsapp/server';

// A user-session RPC stores the link and its immutable contact.opportunity_linked notice before
// dispatch. Candidate listing has no dispatch; explicit resend uses the original event and bytes.
export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
const refused: Record<string, number> = {
  forbidden: 403, contact_not_linked: 404, opportunity_exists: 409, ambiguous_customer: 409,
  nothing_to_resend: 409, command_in_progress: 409, phone_required: 422, rut_required: 422,
  invalid_title: 400, invalid_sale_type: 400, invalid_modality: 400,
};
const failure = (status: number, error: string) => Response.json({ error }, { status, headers: { 'Cache-Control': 'no-store' } });

export async function POST(request: Request) {
  const config = crmCommandsConfig();
  if (!config) return failure(503, 'chat_commands_unavailable');
  let input: unknown;
  try { input = await request.json(); } catch { return failure(400, 'invalid_request'); }
  const parsed = parseContactOpportunityRequest((input && typeof input === 'object' && !Array.isArray(input) ? input : {}) as Record<string, unknown>);
  if (!parsed) return failure(400, 'invalid_request');

  const supabase = await createClient();
  const episode = (parsed.action === 'link_candidates' || parsed.action === 'link_existing')
    ? { p_contact_id: parsed.contactId, p_conversation_id: parsed.conversationId } : null;
  const { data, error } = parsed.action === 'link_candidates'
    ? await supabase.rpc('whatsapp_existing_opportunity_candidates', episode!)
    : parsed.action === 'link_existing'
    ? await supabase.rpc('whatsapp_existing_opportunity_link', { ...episode, p_opportunity_id: parsed.opportunityId })
    : parsed.action === 'create'
    ? await supabase.rpc('whatsapp_contact_opportunity_create', {
      p_conversation_id: parsed.conversationId, p_title: parsed.title, p_sale_type: parsed.saleType,
      p_modality: parsed.modality, p_due_date: parsed.dueDate,
    })
    : await supabase.rpc('whatsapp_contact_opportunity_notice', { p_opportunity_id: parsed.opportunityId });
  if (error) {
    // 42501: no session (anon has no EXECUTE grant).
    const code = error.code === '42501' ? 'forbidden' : error.code === 'P0001' && Object.hasOwn(refused, error.message) ? error.message : null;
    return code ? failure(refused[code], code) : failure(500, 'command_failed');
  }
  if (parsed.action === 'link_candidates') {
    if (!Array.isArray(data)) return failure(500, 'command_failed');
    const opportunities = [];
    for (const entry of data) {
      if (!entry || typeof entry.opportunity_id !== 'string' || typeof entry.code !== 'string' || typeof entry.title !== 'string') return failure(500, 'command_failed');
      opportunities.push({ opportunity_id: entry.opportunity_id, code: entry.code, title: entry.title });
    }
    return Response.json({ opportunities }, { headers: { 'Cache-Control': 'no-store' } });
  }
  if (!data || typeof data.opportunity_id !== 'string' || typeof data.event_id !== 'string' || typeof data.body !== 'string') return failure(500, 'command_failed');

  const sent = await sendCrmEvent({ url: config.bot.url, secret: config.bot.secret, body: data.body });
  const outcome = await recordCommandResult(config, data.event_id, sent);
  // Unrecorded: the row stays `sending`; after 60 seconds «resend» sends the same bytes again.
  const notice: LinkNotice = outcome
    ? { status: outcome.status, http_status: outcome.http_status, error_code: outcome.error_code }
    : { status: 'unrecorded', http_status: null, error_code: 'result_unrecorded' };
  const botResult = sent.response?.result;
  const created = parsed.action === 'link_existing' ? {
    event_id: data.event_id,
    bot_result: notice.status === 'applied' && notice.http_status === 200 && (botResult === 'applied' || botResult === 'duplicate') ? botResult : null,
  } : parsed.action === 'create' && typeof data.code === 'string' ? { code: data.code } : {};
  return Response.json({ opportunity_id: data.opportunity_id, ...created, notice }, { headers: { 'Cache-Control': 'no-store' } });
}
