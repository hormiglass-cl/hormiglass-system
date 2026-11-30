import { timingSafeEqual } from 'node:crypto';
import { isLifecycleDevProject, matchesLifecycleBot } from '../../../../../../lib/integrations/whatsapp/lifecycle-config';
import { dispatchLifecycleHead } from '../../../../../../lib/integrations/whatsapp/lifecycle-dispatch';
import { lifecycleRpc } from '../../../../../../lib/integrations/whatsapp/lifecycle-rpc';
import { sendLifecycleEvent } from '../../../../../../lib/integrations/whatsapp/lifecycle-transport';
import { crmCommandsConfig } from '../../../../../../lib/integrations/whatsapp/server';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
const respond = (body: object, status = 200) => Response.json(body, { status, headers: { 'Cache-Control': 'no-store' } });

export async function POST(request: Request) {
  if (!isLifecycleDevProject(process.env.NEXT_PUBLIC_SUPABASE_URL)) return respond({ error: 'not_found' }, 404);
  const secret = process.env.WHATSAPP_LIFECYCLE_DISPATCH_TOKEN;
  if (!secret || !/^[A-Za-z0-9_-]{32,256}$/.test(secret)) return respond({ error: 'dispatch_unavailable' }, 503);
  const expected = Buffer.from(`Bearer ${secret}`);
  const supplied = Buffer.from(request.headers.get('authorization') ?? '');
  if (supplied.length !== expected.length || !timingSafeEqual(supplied, expected)) return respond({ error: 'forbidden' }, 403);
  const config = crmCommandsConfig();
  if (!config || !matchesLifecycleBot(process.env)) return respond({ error: 'dispatch_unavailable' }, 503);
  const result = await dispatchLifecycleHead({ rpc: lifecycleRpc(config), send: body => sendLifecycleEvent(process.env, body) });
  if (result.kind === 'unavailable') return respond({ error: 'dispatch_unavailable' }, 503);
  return respond(result.kind === 'idle' ? { status: 'idle' } : { status: result.status });
}
