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
const { mapMessageSendResult } = await import("../lib/integrations/whatsapp/message-send.ts");
const { POST } = await import('../app/api/integrations/whatsapp/messages/route.ts');

const devUrl = 'https://whbqrracrxmeuyerrbdg.supabase.co';
const url = 'https://bot.test/webhook/crm-events';
const secret = 'crm-to-bot-local-test-secret-32-bytes!';
const inbound = 'bot-to-crm-local-test-secret-32-bytes!!';
const op = '00000000-0000-4000-8000-000000000001';
const cid = '00000000-0000-4000-8000-0000000000aa';
const body = '{"type":"message.send","event_id":"crm-1"}';
const reply = (status, json) => new Response(JSON.stringify(json), { status, headers: { 'content-type': 'application/json' } });
function configure() {
  for (const k of Object.keys(process.env)) if (k.startsWith('WHATSAPP_')) delete process.env[k];
  Object.assign(process.env, { WHATSAPP_EVENTS_ENABLED: 'true', WHATSAPP_EVENTS_SUPABASE_URL: devUrl, WHATSAPP_EVENTS_SERVICE_ROLE_KEY: 'local-test-service-key', WHATSAPP_EVENTS_HMAC_SECRET: inbound, NEXT_PUBLIC_SUPABASE_URL: devUrl, WHATSAPP_CRM_EVENTS_URL: url, WHATSAPP_CRM_EVENTS_SECRET: secret });
}
const post = payload => POST(new Request('https://crm.test/api/integrations/whatsapp/messages', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(payload) }));
const valid = { opportunity_id: op, client_message_id: cid, text: 'Hola' };
function stubs({ rpc, bot }) {
  const rpcCalls = []; const fetches = [];
  globalThis.__supabaseStub = () => ({ rpc: async (name, args) => { rpcCalls.push({ name, args }); return rpc(name, args); } });
  globalThis.fetch = async (target, init) => { fetches.push({ target: String(target), init }); return bot(init); };
  return { rpcCalls, fetches };
}
const prepared = () => ({ data: { event_id: 'crm-1', body, reused: false }, error: null });
const originalFetch = globalThis.fetch;
test.afterEach(() => { globalThis.fetch = originalFetch; });

test('S3: sends the stored bytes and returns only result, message_id and version', async () => {
  configure();
  const s = stubs({ rpc: prepared, bot: () => reply(200, { event_id: 'crm-1', result: 'sent', message_id: 'wa-1', ownership_version: 5, secret: 'drop' }) });
  const response = await post(valid);
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { result: 'sent', message_id: 'wa-1', ownership_version: 5 });
  assert.deepEqual(s.rpcCalls, [{ name: 'whatsapp_message_send_prepare', args: { p_opportunity_id: op, p_client_message_id: cid, p_text: 'Hola' } }]);
  assert.equal(s.fetches.length, 1); assert.equal(s.fetches[0].target, url); assert.equal(s.fetches[0].init.body, body);
});

test('S3: 409 ownership_conflict from the bot is returned as a conflict', async () => {
  configure();
  stubs({ rpc: prepared, bot: () => reply(409, { error: 'ownership_conflict', holder_crm_seller_id: 'x' }) });
  const response = await post(valid);
  assert.equal(response.status, 409);
  assert.deepEqual(await response.json(), { error: 'ownership_conflict' });
});

test('S3: bot 503 or network failure is retryable and reported as not sent', async () => {
  configure();
  const sleeps = [];
  stubs({ rpc: prepared, bot: () => reply(503, { error: 'receiver_unavailable' }) });
  const response = await Promise.race([post(valid), new Promise(r => setTimeout(r, 4000, 'slow'))]);
  assert.equal(response.status, 503);
  assert.deepEqual(await response.json(), { error: 'receiver_unavailable' }); void sleeps;
});

test('mapper: 200 without a matching event or message_id is never reported as sent', () => {
  assert.equal(mapMessageSendResult({ httpStatus: 200, response: { result: 'sent', event_id: 'other', message_id: 'm' }, attempts: 1 }, 'crm-1').status, 503);
  assert.equal(mapMessageSendResult({ httpStatus: 200, response: { result: 'sent', event_id: 'crm-1' }, attempts: 1 }, 'crm-1').status, 503);
  assert.equal(mapMessageSendResult({ httpStatus: 422, response: { error: 'x' }, attempts: 1 }, 'crm-1').status, 502);
  assert.equal(mapMessageSendResult({ httpStatus: null, response: null, attempts: 3 }, 'crm-1').status, 503);
});

test('route validates input, maps refused preparation and stays off without configuration', async () => {
  configure();
  const s = stubs({ rpc: () => ({ data: null, error: { code: 'P0001', message: 'forbidden' } }), bot: () => { throw new Error('no bot call'); } });
  assert.equal((await post({ ...valid, client_message_id: 'nope' })).status, 400);
  assert.equal((await post({ ...valid, text: 5 })).status, 400);
  assert.equal(s.rpcCalls.length, 0);
  assert.equal((await post(valid)).status, 403);
  assert.equal(s.fetches.length, 0);
  delete process.env.WHATSAPP_CRM_EVENTS_URL;
  assert.equal((await post(valid)).status, 503);
});

test('S3b: message.send accepts one contact key and rejects ambiguous input before preparation', async () => {
  configure();
  const s = stubs({ rpc: () => ({ error: { code: 'P0001', message: 'ownership_conflict' } }) });
  const fields = { client_message_id: cid, text: 'Hola' };
  for (const keys of [{}, { contact_id: '' }, { contact_id: null }, { contact_id: 'x'.repeat(129) }, { contact_id: 'wa:1', opportunity_id: op }, { contact_id: 'wa:1', conversation_id: 'wa:2' }]) {
    const response = await post({ ...fields, ...keys });
    assert.equal(response.status, 400);
    assert.equal(await response.text(), '{"error":"invalid_request"}');
  }
  const response = await post({ ...fields, contact_id: 'wa:1' });
  assert.equal(response.status, 409);
  assert.equal(await response.text(), '{"error":"ownership_conflict"}');
  assert.deepEqual(s.rpcCalls, [{ name: 'whatsapp_contact_message_send_prepare', args: { p_contact_id: 'wa:1', p_client_message_id: cid, p_text: 'Hola' } }]);
  assert.deepEqual(s.fetches, []);
});

// 1.2d: without a linked opportunity the message is keyed by the bot's conversation_id.
test('1.2d: sends by conversation through the conversation preparation and the same signed send', async () => {
  configure();
  const s = stubs({ rpc: prepared, bot: () => reply(200, { event_id: 'crm-1', result: 'sent', message_id: 'wa-2', ownership_version: 2 }) });
  const response = await post({ conversation_id: 'wa-chat:1', client_message_id: cid, text: 'Hola' });
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { result: 'sent', message_id: 'wa-2', ownership_version: 2 });
  assert.deepEqual(s.rpcCalls, [{ name: 'whatsapp_conversation_message_send_prepare', args: { p_conversation_id: 'wa-chat:1', p_client_message_id: cid, p_text: 'Hola' } }]);
  assert.equal(s.fetches.length, 1); assert.equal(s.fetches[0].init.body, body);
  assert.match(s.fetches[0].init.headers['X-CRM-Signature'], /^v1=[a-f0-9]{64}$/);
});

test('1.2d: 422 unknown_conversation is not retried and is shown like other rejections', async () => {
  configure();
  const s = stubs({ rpc: prepared, bot: () => reply(422, { error: 'unknown_conversation' }) });
  const response = await post({ conversation_id: 'wa-chat:1', client_message_id: cid, text: 'Hola' });
  assert.equal(response.status, 502);
  assert.deepEqual(await response.json(), { error: 'send_rejected' });
  assert.equal(s.fetches.length, 1, 'one attempt only');
});

test('1.2d: exactly one valid chat key; conversation refusals map like the opportunity path', async () => {
  configure();
  const s = stubs({ rpc: () => ({ data: null, error: { code: 'P0001', message: 'chat_not_linked' } }), bot: () => { throw new Error('no bot call'); } });
  for (const bad of [{ ...valid, conversation_id: 'wa-chat:1' }, { conversation_id: 'bad id', client_message_id: cid, text: 'Hola' }, { conversation_id: '', client_message_id: cid, text: 'Hola' }, { client_message_id: cid, text: 'Hola' }]) {
    const response = await post(bad);
    assert.equal(response.status, 400, JSON.stringify(bad)); assert.deepEqual(await response.json(), { error: 'invalid_request' });
  }
  assert.equal(s.rpcCalls.length, 0);
  const refused = await post({ conversation_id: 'wa-chat:1', client_message_id: cid, text: 'Hola' });
  assert.equal(refused.status, 404); assert.deepEqual(await refused.json(), { error: 'chat_not_linked' });
  assert.equal(s.fetches.length, 0);
});

test('1.2d: an opportunity send keeps calling the opportunity preparation with the same arguments', async () => {
  configure();
  const s = stubs({ rpc: prepared, bot: () => reply(200, { event_id: 'crm-1', result: 'sent', message_id: 'wa-1', ownership_version: 5 }) });
  assert.equal((await post(valid)).status, 200);
  assert.deepEqual(s.rpcCalls, [{ name: 'whatsapp_message_send_prepare', args: { p_opportunity_id: op, p_client_message_id: cid, p_text: 'Hola' } }]);
});
