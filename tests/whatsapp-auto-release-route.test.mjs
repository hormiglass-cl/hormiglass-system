import test from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { readFileSync, existsSync } from 'node:fs';
import ts from 'typescript';
registerHooks({
  resolve(s, c, next) {
    if (s === 'server-only') return { url: 'data:text/javascript,export{}', shortCircuit: true };
    if (s === 'next/headers') return { url: 'data:text/javascript,export const cookies=async()=>({getAll:()=>[],set(){}})', shortCircuit: true };
    if (s === '@supabase/ssr') return { url: 'data:text/javascript,export const createServerClient=(...a)=>globalThis.__supabaseStub(...a)', shortCircuit: true };
    if (s.startsWith('.') && c.parentURL && !/\.[a-z]+$/i.test(s)) {
      const u = new URL(`${s}.ts`, c.parentURL); if (existsSync(u)) return next(u.href, c);
    }
    return next(s, c);
  },
  load(u, c, next) {
    if (u.endsWith('.ts')) return { format: 'module', source: ts.transpileModule(readFileSync(new URL(u), 'utf8'), { compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 } }).outputText, shortCircuit: true };
    return next(u, c);
  },
});
const { POST } = await import('../app/api/integrations/whatsapp/chat/auto-release/route.ts');

const secret = 'crm-to-bot-local-test-secret-32-bytes!';
const inbound = 'bot-to-crm-local-test-secret-32-bytes!!';
const url = 'https://bot.test/webhook/crm-events';
const devUrl = 'https://whbqrracrxmeuyerrbdg.supabase.co';
const op = '00000000-0000-4000-8000-000000000001';
const body = '{"schema_version":1,"protocol_revision":"1.3","event_id":"crm-9","type":"chat.release","occurred_at":"2026-12-10T12:00:00Z","data":{"contact_id":"wa-1","crm_seller_id":"00000000-0000-4000-8000-000000000002","ownership_version":4}}';
const reply = (status, json) => new Response(JSON.stringify(json), { status, headers: { 'content-type': 'application/json' } });
function configure(extra = {}) {
  for (const k of Object.keys(process.env)) if (k.startsWith('WHATSAPP_')) delete process.env[k];
  Object.assign(process.env, { WHATSAPP_EVENTS_ENABLED: 'true', WHATSAPP_EVENTS_SUPABASE_URL: devUrl, WHATSAPP_EVENTS_SERVICE_ROLE_KEY: 'local-test-service-key', WHATSAPP_EVENTS_HMAC_SECRET: inbound, NEXT_PUBLIC_SUPABASE_URL: devUrl, WHATSAPP_CRM_EVENTS_URL: url, WHATSAPP_CRM_EVENTS_SECRET: secret, ...extra });
}
const post = payload => POST(new Request('https://crm.test/api/integrations/whatsapp/chat/auto-release', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(payload) }));
function stubs({ rpc, bot, record }) {
  const rpcCalls = []; const fetches = [];
  globalThis.__supabaseStub = () => ({ rpc: async (name, args) => { rpcCalls.push({ name, args }); return rpc(name, args); } });
  globalThis.fetch = async (target, init) => {
    fetches.push({ target: String(target), init });
    if (String(target) === url) return bot(init);
    const args = JSON.parse(init.body);
    return record ? record(args) : reply(200, { event_id: args.p_event_id, type: 'chat.release', status: 'applied', http_status: args.p_http_status, error_code: null, holder_crm_seller_id: null, ownership_version: 5, owner: 'bot' });
  };
  return { rpcCalls, fetches };
}
const originalFetch = globalThis.fetch;
test.afterEach(() => { globalThis.fetch = originalFetch; });

test('S4: unavailable configuration answers 503 before any session or network work', async () => {
  configure({ WHATSAPP_CRM_EVENTS_URL: '' });
  const s = stubs({ rpc: () => { throw new Error('unexpected'); }, bot: () => { throw new Error('unexpected'); } });
  const response = await post({ opportunity_id: op });
  assert.equal(response.status, 503);
  assert.deepEqual(await response.json(), { error: 'chat_commands_unavailable' });
  assert.equal(s.rpcCalls.length + s.fetches.length, 0);
});

test('S4: input must be one opportunity UUID; refusals map to HTTP statuses', async () => {
  configure();
  for (const bad of [{}, { opportunity_id: 'x' }, { opportunity_id: op, extra: 1 }]) {
    stubs({ rpc: () => { throw new Error('unexpected'); }, bot: () => { throw new Error('unexpected'); } });
    const response = await post(bad);
    assert.equal(response.status, 400);
    assert.deepEqual(await response.json(), { error: 'invalid_request' });
  }
  for (const [error, status, code] of [[{ code: 'P0001', message: 'forbidden' }, 403, 'forbidden'], [{ code: '42501', message: 'denied' }, 403, 'forbidden'], [{ code: 'P0001', message: 'other' }, 500, 'command_failed']]) {
    const s = stubs({ rpc: () => ({ data: null, error }), bot: () => { throw new Error('unexpected'); } });
    const response = await post({ opportunity_id: op });
    assert.equal(response.status, status);
    assert.deepEqual(await response.json(), { error: code });
    assert.equal(s.fetches.length, 0);
  }
});

test('S4: a sale that releases nothing sends nothing', async () => {
  configure();
  const s = stubs({ rpc: () => ({ data: [], error: null }), bot: () => { throw new Error('unexpected'); } });
  const response = await post({ opportunity_id: op });
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { released: [] });
  assert.deepEqual(s.rpcCalls, [{ name: 'whatsapp_opportunity_auto_release', args: { p_opportunity_id: op } }]);
  assert.equal(s.fetches.length, 0);
});

test('S4: each prepared release is sent with its stored bytes and recorded with the service key', async () => {
  configure();
  const s = stubs({ rpc: () => ({ data: [{ event_id: 'crm-9', body, reused: false, contact_keyed: true, auto_ack: false }], error: null }),
    bot: () => reply(200, { result: 'applied', ownership_version: 5 }) });
  const response = await post({ opportunity_id: op });
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { released: [{ event_id: 'crm-9', type: 'chat.release', status: 'applied', http_status: 200, error_code: null, holder_crm_seller_id: null, ownership_version: 5, owner: 'bot' }] });
  const [bot, result] = s.fetches;
  assert.equal(bot.target, url);
  assert.equal(bot.init.body, body);
  assert.equal(result.target, `${devUrl}/rest/v1/rpc/whatsapp_chat_command_result`);
  assert.equal(result.init.headers.Authorization, 'Bearer local-test-service-key');
  assert.equal(JSON.parse(result.init.body).p_event_id, 'crm-9');
});

test('S4: an unrecorded outcome is reported per release', async () => {
  configure();
  stubs({ rpc: () => ({ data: [{ event_id: 'crm-9', body, reused: false, contact_keyed: true, auto_ack: false }], error: null }),
    bot: () => reply(200, { result: 'applied', ownership_version: 5 }), record: () => reply(500, { message: 'db down' }) });
  const response = await post({ opportunity_id: op });
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { released: [{ event_id: 'crm-9', error: 'result_unrecorded' }] });
});
