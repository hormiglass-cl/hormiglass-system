import './helpers/whatsapp-typescript.mjs';
import { registerHooks } from 'node:module';
import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import ts from 'typescript';

registerHooks({ resolve(specifier, context, next) {
  if (specifier === 'server-only') return { url: 'data:text/javascript,export{}', shortCircuit: true };
  if (specifier.endsWith('/lib/supabase/server')) {
    return { url: 'data:text/javascript,export const createClient = () => globalThis.lifecycleSession', shortCircuit: true };
  }
  return next(specifier, context);
}, load(url, context, next) {
  if (!url.endsWith('.ts')) return next(url, context);
  const { outputText } = ts.transpileModule(readFileSync(new URL(url), 'utf8'),
    { compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 } });
  return { format: 'module', source: outputText, shortCircuit: true };
} });

const { POST: reopen } = await import('../app/api/integrations/whatsapp/lifecycle/reopen/route.ts');
const { POST: dispatch } = await import('../app/api/integrations/whatsapp/lifecycle/dispatch/route.ts');
const { POST: recover } = await import('../app/api/integrations/whatsapp/lifecycle/recover/route.ts');
const db = 'https://whbqrracrxmeuyerrbdg.supabase.co';
const bot = 'https://bot.invalid/crm-events';
const actor = '10000000-0000-4000-8000-000000000001';
const opportunity = '10000000-0000-4000-8000-000000000002';
const seller = '10000000-0000-4000-8000-000000000003';
const event = `crm-${opportunity}`;
const token = 'synthetic_dispatch_token_only_for_test_not_live';

function state(t, { user = { id: actor }, admin = true, settings = {} } = {}) {
  const saved = process.env;
  process.env = { NEXT_PUBLIC_SUPABASE_URL: db, WHATSAPP_EVENTS_ENABLED: 'true', WHATSAPP_EVENTS_SUPABASE_URL: db,
    WHATSAPP_EVENTS_HMAC_SECRET: 'synthetic-inbound-signing-secret-123456', WHATSAPP_EVENTS_SERVICE_ROLE_KEY: 'synthetic-key',
    WHATSAPP_CRM_EVENTS_URL: bot, WHATSAPP_LIFECYCLE_BOT_URL: bot,
    WHATSAPP_CRM_EVENTS_SECRET: 'synthetic-outbound-signing-secret-123456', WHATSAPP_LIFECYCLE_DISPATCH_TOKEN: token, ...settings };
  t.after(() => { process.env = saved; delete globalThis.lifecycleSession; });
  const profile = { select: () => profile, eq: () => profile,
    maybeSingle: async () => ({ data: admin ? { id: seller } : null, error: null }) };
  globalThis.lifecycleSession = { auth: { getUser: async () => ({ data: { user }, error: null }) }, from: () => profile };
}

function request(body, authorization) {
  return new Request('https://crm.invalid/api/integrations/whatsapp/lifecycle/test', {
    method: 'POST', headers: { 'Content-Type': 'application/json', ...(authorization ? { authorization } : {}) },
    body: JSON.stringify(body),
  });
}

async function expect(response, status, json) {
  assert.equal(response.status, status);
  assert.equal(response.headers.get('cache-control'), 'no-store');
  assert.deepEqual(await response.json(), json);
}

test('S7: production refuses all three routes before authentication, service lookup or bot traffic', async t => {
  state(t, { settings: { NEXT_PUBLIC_SUPABASE_URL: 'https://production.invalid' } });
  delete globalThis.lifecycleSession;
  t.mock.method(globalThis, 'fetch', async () => { throw new Error('unexpected network'); });
  for (const handler of [reopen, dispatch, recover]) await expect(await handler(request({})), 404, { error: 'not_found' });
  assert.equal(fetch.mock.callCount(), 0);
});

test('S5/S6: callers cannot supply trusted identity or dispatch/recover without their own authorization', async t => {
  state(t, { user: null });
  t.mock.method(globalThis, 'fetch', async () => { throw new Error('unexpected network'); });
  await expect(await reopen(request({ opportunity_id: opportunity, actor })), 400, { error: 'invalid_request' });
  await expect(await reopen(request({ opportunity_id: opportunity })), 403, { error: 'forbidden' });
  await expect(await dispatch(request({}, 'Bearer wrong')), 403, { error: 'forbidden' });
  await expect(await recover(request({ opportunity_id: opportunity, event_id: event, reason: 'legitimate change' })), 403, { error: 'forbidden' });
  assert.equal(fetch.mock.callCount(), 0);
});

test('S5: an approved dev route uses the verified session, exact precheck, and unchanged tuple in save', async t => {
  state(t);
  const identity = { contact_id: 'wa-demo-contact-1', crm_opportunity_id: opportunity, crm_seller_id: seller };
  const replies = [identity, { eligible: true }, { opportunity_id: opportunity, opportunity_version: 1, event_id: event }];
  t.mock.method(globalThis, 'fetch', async () => Response.json(replies.shift()));
  await expect(await reopen(request({ opportunity_id: opportunity })), 200, { mode: 'linked', opportunity_id: opportunity });
  const calls = fetch.mock.calls.map(x => x.arguments);
  assert.deepEqual(calls.map(([url, init]) => [url, JSON.parse(init.body)]), [
    [`${db}/rest/v1/rpc/whatsapp_lifecycle_reopen_context`, { p_actor_auth_id: actor, p_opportunity_id: opportunity }],
    [bot, { schema_version: 1, protocol_revision: '1.3', type: 'opportunity.reopen_check', data: identity }],
    [`${db}/rest/v1/rpc/whatsapp_lifecycle_reopen_prechecked`, { p_actor_auth_id: actor, p_opportunity_id: opportunity,
      p_contact_id: identity.contact_id, p_crm_seller_id: seller }],
  ]);
  assert.ok(calls[1][1].headers['X-CRM-Signature']);
  assert.equal(calls[1][1].headers.Authorization, undefined);
});

test('S7: the opted-in bot destination must match the command channel exactly', async t => {
  state(t, { settings: { WHATSAPP_LIFECYCLE_BOT_URL: 'https://other.invalid/crm-events' } });
  t.mock.method(globalThis, 'fetch', async () => { throw new Error('unexpected network'); });
  await expect(await reopen(request({ opportunity_id: opportunity })), 503, { error: 'precheck_unavailable' });
  await expect(await dispatch(request({}, `Bearer ${token}`)), 503, { error: 'dispatch_unavailable' });
  assert.equal(fetch.mock.callCount(), 0);
});
