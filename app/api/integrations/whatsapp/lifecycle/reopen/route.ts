import { createClient } from '../../../../../../lib/supabase/server';
import { crmCommandsConfig } from '../../../../../../lib/integrations/whatsapp/server';
import { readBoundedJson, parseChatTarget } from '../../../../../../lib/integrations/whatsapp/crm-sender';
import { isLifecycleDevProject, matchesLifecycleBot } from '../../../../../../lib/integrations/whatsapp/lifecycle-config';
import { lifecycleRpc } from '../../../../../../lib/integrations/whatsapp/lifecycle-rpc';
import { reopenLinkedOpportunity } from '../../../../../../lib/integrations/whatsapp/lifecycle-reopen';
import { checkOpportunityReopen } from '../../../../../../lib/integrations/whatsapp/lifecycle-transport';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
const respond = (body: object, status = 200) => Response.json(body, { status, headers: { 'Cache-Control': 'no-store' } });
const refused: Record<string, number> = {
  forbidden: 403, contact_mismatch: 422, identity_conflict: 409, invalid_seller: 422, not_reopenable: 409,
  whatsapp_lifecycle_retry: 409, whatsapp_lifecycle_disabled: 409,
};

export async function POST(request: Request) {
  if (!isLifecycleDevProject(process.env.NEXT_PUBLIC_SUPABASE_URL)) return respond({ error: 'not_found' }, 404);
  if (request.headers.get('content-type')?.split(';')[0].trim() !== 'application/json') {
    return respond({ error: 'invalid_request' }, 400);
  }
  const input = await readBoundedJson(new Response(request.body), 512);
  const target = input && Object.keys(input).length === 1 ? parseChatTarget(input) : null;
  if (!target || !('opportunityId' in target)) return respond({ error: 'invalid_request' }, 400);
  const supabase = await createClient();
  const { data: { user }, error } = await supabase.auth.getUser();
  if (error || !user) return respond({ error: 'forbidden' }, 403);

  const config = crmCommandsConfig();
  if (!config || !matchesLifecycleBot(process.env)) return respond({ error: 'precheck_unavailable' }, 503);
  const rpc = lifecycleRpc(config);
  const result = await reopenLinkedOpportunity(user.id, target.opportunityId.toLowerCase(), {
    context: (actor, opportunity) => rpc('reopen_context', { p_actor_auth_id: actor, p_opportunity_id: opportunity }),
    precheck: identity => checkOpportunityReopen(process.env, identity),
    write: (actor, identity) => rpc('reopen_prechecked', {
      p_actor_auth_id: actor, p_opportunity_id: identity.opportunityId,
      p_contact_id: identity.contactId, p_crm_seller_id: identity.sellerId,
    }),
  });
  if (result.kind === 'refused') return respond({ error: result.code }, Object.hasOwn(refused, result.code) ? refused[result.code] : 503);
  return result.kind === 'legacy'
    ? respond({ mode: 'legacy' })
    : respond({ mode: 'linked', opportunity_id: result.opportunityId });
}
