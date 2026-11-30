import { createClient } from '../../../../../../lib/supabase/server';
import { readBoundedJson, parseChatTarget } from '../../../../../../lib/integrations/whatsapp/crm-sender';
import { isLifecycleDevProject, matchesLifecycleBot } from '../../../../../../lib/integrations/whatsapp/lifecycle-config';
import { recoverLifecycleHead } from '../../../../../../lib/integrations/whatsapp/lifecycle-dispatch';
import { lifecycleRpc } from '../../../../../../lib/integrations/whatsapp/lifecycle-rpc';
import { checkOpportunityReopen } from '../../../../../../lib/integrations/whatsapp/lifecycle-transport';
import { crmCommandsConfig } from '../../../../../../lib/integrations/whatsapp/server';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
const respond = (body: object, status = 200) => Response.json(body, { status, headers: { 'Cache-Control': 'no-store' } });
const refused: Record<string, number> = {
  forbidden: 403, contact_mismatch: 422, identity_conflict: 409, invalid_seller: 422, not_reopenable: 409,
  reconciliation_required: 409, whatsapp_lifecycle_disabled: 409, whatsapp_lifecycle_retry: 409, recovery_reason_required: 400, stale_recovery: 409,
};

export async function POST(request: Request) {
  if (!isLifecycleDevProject(process.env.NEXT_PUBLIC_SUPABASE_URL)) return respond({ error: 'not_found' }, 404);
  if (request.headers.get('content-type')?.split(';')[0].trim() !== 'application/json') return respond({ error: 'invalid_request' }, 400);
  const parsed = await readBoundedJson(new Response(request.body), 4096);
  const target = parsed && parseChatTarget({ opportunity_id: parsed.opportunity_id });
  const reason = typeof parsed?.reason === 'string' ? parsed.reason.trim() : '';
  const event = parsed?.event_id;
  if (!target || !('opportunityId' in target) || !parsed || Object.keys(parsed).length !== 3 ||
      typeof event !== 'string' || !/^crm-[0-9a-f-]{36}$/i.test(event) || !reason || reason.length > 500) {
    return respond({ error: 'invalid_request' }, 400);
  }
  const supabase = await createClient();
  const { data: { user }, error } = await supabase.auth.getUser();
  if (error || !user) return respond({ error: 'forbidden' }, 403);
  const { data: admin, error: profileError } = await supabase.from('usuarios').select('id')
    .eq('auth_id', user.id).eq('activo', true).eq('rol', 'admin').maybeSingle();
  if (profileError || !admin) return respond({ error: 'forbidden' }, 403);

  const config = crmCommandsConfig();
  if (!config || !matchesLifecycleBot(process.env)) return respond({ error: 'precheck_unavailable' }, 503);
  const result = await recoverLifecycleHead({ actor: user.id, event, reason, opportunity: target.opportunityId.toLowerCase() }, {
    rpc: lifecycleRpc(config), precheck: identity => checkOpportunityReopen(process.env, identity),
  });
  return result.kind === 'pending' ? respond({ status: 'pending' })
    : respond({ error: result.code }, Object.hasOwn(refused, result.code) ? refused[result.code] : 503);
}
