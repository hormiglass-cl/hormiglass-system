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
const { verifySignature } = await import('../lib/integrations/whatsapp/hmac.ts');
const { POST: handoffPOST } = await import('../app/api/integrations/whatsapp/handoff/route.ts');
const { POST: chatPOST } = await import('../app/api/integrations/whatsapp/chat/route.ts');

// 1.2d T3: «Atender» / «Cerrar contingencia» go through the chat command outbox, sender and recording.
const secret = 'crm-to-bot-local-test-secret-32-bytes!';
const inbound = 'bot-to-crm-local-test-secret-32-bytes!!';
const url = 'https://bot.test/webhook/crm-events';
const devUrl = 'https://whbqrracrxmeuyerrbdg.supabase.co';
const op = '00000000-0000-4000-8000-000000000001';
const seller = '00000000-0000-4000-8000-000000000002';
const ackBody = `{"schema_version":1,"protocol_revision":"1.2","event_id":"crm-a","type":"handoff.acknowledged","occurred_at":"2026-11-24T12:00:00Z","data":{"handoff_id":"wa-h1","crm_seller_id":"${seller}"}}`;
const takeBody = `{"schema_version":1,"protocol_revision":"1.2","event_id":"crm-t","type":"chat.take","occurred_at":"2026-11-24T12:00:00Z","data":{"conversation_id":"wa-chat","crm_seller_id":"${seller}","ownership_version":0}}`;
const reply = (status, json) => new Response(JSON.stringify(json), { status, headers: { 'content-type': 'application/json' } });

function configure(extra = {}) {
  for (const k of Object.keys(process.env)) if (k.startsWith('WHATSAPP_')) delete process.env[k];
  Object.assign(process.env, { WHATSAPP_EVENTS_ENABLED: 'true', WHATSAPP_EVENTS_SUPABASE_URL: devUrl, WHATSAPP_EVENTS_SERVICE_ROLE_KEY: 'local-test-service-key', WHATSAPP_EVENTS_HMAC_SECRET: inbound, NEXT_PUBLIC_SUPABASE_URL: devUrl, WHATSAPP_CRM_EVENTS_URL: url, WHATSAPP_CRM_EVENTS_SECRET: secret, ...extra });
}
const request = (path, payload) => new Request(`https://crm.test/api/integrations/whatsapp/${path}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(payload) });
const handoff = payload => handoffPOST(request('handoff', payload));
const chat = payload => chatPOST(request('chat', payload));
// The result RPC echoes what it was given, the way whatsapp_chat_command_result records it.
const types = { 'crm-a': 'handoff.acknowledged', 'crm-r': 'handoff.resolved', 'crm-t': 'chat.take' };
function stubs({ rpc, bot }) {
  const rpcCalls = []; const fetches = [];
  globalThis.__supabaseStub = () => ({ rpc: async (name, args) => { rpcCalls.push({ name, args }); return rpc(name, args); } });
  globalThis.fetch = async (target, init) => {
    fetches.push({ target: String(target), init });
    if (String(target) === url) return bot(init);
    const args = JSON.parse(init.body);
    const status = args.p_http_status === 200 ? 'applied' : args.p_http_status === 503 || args.p_http_status === null ? 'retryable' : 'rejected';
    return reply(200, { event_id: args.p_event_id, type: types[args.p_event_id], status, http_status: args.p_http_status, error_code: status === 'rejected' ? args.p_response?.error ?? null : null, holder_crm_seller_id: null, ownership_version: 1, owner: 'human' });
  };
  return { rpcCalls, fetches, botCalls: () => fetches.filter(f => f.target === url) };
}
const originalFetch = globalThis.fetch;
test.afterEach(() => { globalThis.fetch = originalFetch; });
const unexpected = () => { throw new Error('unexpected'); };

test('S3: handoff route is off without the CRM events configuration, before any session or network work', async () => {
  configure({ WHATSAPP_CRM_EVENTS_URL: '' });
  const s = stubs({ rpc: unexpected, bot: unexpected });
  const response = await handoff({ conversation_id: 'wa-chat', action: 'acknowledge' });
  assert.equal(response.status, 503); assert.deepEqual(await response.json(), { error: 'chat_commands_unavailable' });
  assert.equal(s.rpcCalls.length + s.fetches.length, 0);
});

test('S3: handoff route accepts exactly one chat key and the actions acknowledge or resolve', async () => {
  configure();
  for (const bad of [{}, { conversation_id: 'wa-chat', action: 'take' }, { conversation_id: 'wa-chat' }, { opportunity_id: op, conversation_id: 'wa-chat', action: 'resolve' }, { opportunity_id: 'x', action: 'resolve' }, { conversation_id: 'bad id', action: 'acknowledge' }]) {
    const s = stubs({ rpc: unexpected, bot: unexpected });
    const response = await handoff(bad);
    assert.equal(response.status, 400, JSON.stringify(bad)); assert.deepEqual(await response.json(), { error: 'invalid_request' });
    assert.equal(s.rpcCalls.length + s.fetches.length, 0);
  }
});

test('S3: each chat key and action calls its handoff RPC; refusals map to HTTP statuses and send nothing', async () => {
  configure();
  for (const [payload, call] of [
    [{ conversation_id: 'wa-chat', action: 'acknowledge' }, { name: 'whatsapp_conversation_handoff_command', args: { p_conversation_id: 'wa-chat', p_type: 'handoff.acknowledged' } }],
    [{ conversation_id: 'wa-chat', action: 'resolve' }, { name: 'whatsapp_conversation_handoff_command', args: { p_conversation_id: 'wa-chat', p_type: 'handoff.resolved' } }],
    [{ opportunity_id: op, action: 'acknowledge' }, { name: 'whatsapp_handoff_command', args: { p_opportunity_id: op, p_type: 'handoff.acknowledged' } }],
    [{ opportunity_id: op, action: 'resolve' }, { name: 'whatsapp_handoff_command', args: { p_opportunity_id: op, p_type: 'handoff.resolved' } }],
  ]) {
    for (const [code, status] of [['forbidden', 403], ['chat_not_linked', 404], ['no_open_handoff', 404], ['invalid_command', 400], ['already_acknowledged', 409], ['command_in_progress', 409], ['something else', 500], ['anon', 403]]) {
      const s = stubs({ rpc: () => ({ data: null, error: code === 'anon' ? { code: '42501', message: 'permission denied' } : { code: 'P0001', message: code } }), bot: unexpected });
      const response = await handoff(payload);
      assert.equal(response.status, status, code);
      assert.deepEqual(await response.json(), { error: status === 500 ? 'command_failed' : code === 'anon' ? 'forbidden' : code });
      assert.deepEqual(s.rpcCalls, [call]);
      assert.equal(s.fetches.length, 0, 'refused commands send nothing');
    }
  }
});

test('S3: «Atender» sends the stored bytes signed like chat.take and records the 200 with the service key', async () => {
  configure();
  const s = stubs({ rpc: () => ({ data: { event_id: 'crm-a', body: ackBody, reused: false }, error: null }), bot: () => reply(200, { event_id: 'crm-a', result: 'applied' }) });
  const response = await handoff({ conversation_id: 'wa-chat', action: 'acknowledge' });
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { event_id: 'crm-a', type: 'handoff.acknowledged', status: 'applied', http_status: 200, error_code: null, holder_crm_seller_id: null, ownership_version: 1, owner: 'human' });
  const [bot, result] = s.fetches;
  assert.equal(bot.target, url); assert.equal(bot.init.body, ackBody, 'exact stored bytes');
  assert.deepEqual(Object.keys(JSON.parse(bot.init.body).data), ['handoff_id', 'crm_seller_id']);
  assert.ok(verifySignature(Buffer.from(ackBody), bot.init.headers['X-CRM-Timestamp'], bot.init.headers['X-CRM-Signature'], secret, Number(bot.init.headers['X-CRM-Timestamp']) * 1000));
  assert.equal(result.target, `${devUrl}/rest/v1/rpc/whatsapp_chat_command_result`);
  assert.equal(result.init.headers.Authorization, 'Bearer local-test-service-key');
  assert.deepEqual(JSON.parse(result.init.body), { p_event_id: 'crm-a', p_http_status: 200, p_response: { event_id: 'crm-a', result: 'applied' }, p_attempts: 1 });
});

test('S3: 409 invalid_transition and 422 unknown_handoff stop after one attempt and come back as rejections', async () => {
  configure();
  for (const [status, error] of [[409, 'invalid_transition'], [422, 'unknown_handoff']]) {
    const s = stubs({ rpc: () => ({ data: { event_id: 'crm-r', body: ackBody, reused: false }, error: null }), bot: () => reply(status, { error }) });
    const response = await handoff({ opportunity_id: op, action: 'resolve' });
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), { event_id: 'crm-r', type: 'handoff.resolved', status: 'rejected', http_status: status, error_code: error, holder_crm_seller_id: null, ownership_version: 1, owner: 'human' });
    assert.equal(s.botCalls().length, 1, 'never retried');
    assert.equal(JSON.parse(s.fetches[1].init.body).p_http_status, status);
  }
});

test('S3: 503 and network errors retry the same bytes, then are recorded as retryable', async () => {
  configure();
  const replies = [reply(503, {}), new TypeError('fetch failed'), reply(503, { error: 'unavailable' })];
  const s = stubs({ rpc: () => ({ data: { event_id: 'crm-a', body: ackBody, reused: true }, error: null }), bot: () => { const next = replies.shift(); if (next instanceof Error) throw next; return next; } });
  const response = await handoff({ conversation_id: 'wa-chat', action: 'acknowledge' });
  assert.equal((await response.json()).status, 'retryable');
  assert.equal(s.botCalls().length, 3);
  assert.equal(new Set(s.botCalls().map(c => c.init.body)).size, 1);
  assert.deepEqual(JSON.parse(s.fetches.at(-1).init.body), { p_event_id: 'crm-a', p_http_status: 503, p_response: { error: 'unavailable' }, p_attempts: 3 });
});

test('S3: handoff route answers result_unrecorded when the outcome cannot be stored', async () => {
  configure();
  stubs({ rpc: () => ({ data: { event_id: 'crm-a', body: ackBody, reused: false }, error: null }), bot: () => reply(200, { result: 'applied' }) });
  const bot = globalThis.fetch;
  globalThis.fetch = async (target, init) => String(target) === url ? bot(target, init) : reply(500, { message: 'db down' });
  const response = await handoff({ conversation_id: 'wa-chat', action: 'acknowledge' });
  assert.equal(response.status, 503); assert.deepEqual(await response.json(), { error: 'result_unrecorded' });
});

test('S3: an applied chat.take sends the queued acknowledgement for the same chat and reports it', async () => {
  configure();
  const s = stubs({
    rpc: name => ({ data: name === 'whatsapp_conversation_chat_command' ? { event_id: 'crm-t', body: takeBody, reused: false } : { event_id: 'crm-a', body: ackBody, reused: true }, error: null }),
    bot: init => reply(200, JSON.parse(init.body).type === 'chat.take' ? { result: 'applied', ownership_version: 1 } : { result: 'applied' }),
  });
  const response = await chat({ conversation_id: 'wa-chat', action: 'take' });
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { event_id: 'crm-t', type: 'chat.take', status: 'applied', http_status: 200, error_code: null, holder_crm_seller_id: null, ownership_version: 1, owner: 'human', acknowledgement: { status: 'applied', error_code: null } });
  assert.deepEqual(s.rpcCalls, [
    { name: 'whatsapp_conversation_chat_command', args: { p_conversation_id: 'wa-chat', p_type: 'chat.take' } },
    { name: 'whatsapp_conversation_handoff_command', args: { p_conversation_id: 'wa-chat', p_type: 'handoff.acknowledged' } },
  ]);
  assert.deepEqual(s.botCalls().map(c => c.init.body), [takeBody, ackBody]);
  assert.deepEqual(s.fetches.filter(f => f.target !== url).map(f => JSON.parse(f.init.body).p_event_id), ['crm-t', 'crm-a']);
});

test('S3: a rejected automatic acknowledgement is reported with its code', async () => {
  configure();
  stubs({
    rpc: name => ({ data: name === 'whatsapp_handoff_command' ? { event_id: 'crm-a', body: ackBody, reused: true } : { event_id: 'crm-t', body: takeBody, reused: false }, error: null }),
    bot: init => JSON.parse(init.body).type === 'chat.take' ? reply(200, { result: 'applied', ownership_version: 1 }) : reply(409, { error: 'invalid_transition' }),
  });
  const response = await chat({ opportunity_id: op, action: 'take' });
  assert.deepEqual((await response.json()).acknowledgement, { status: 'rejected', error_code: 'invalid_transition' });
});

test('S3: no acknowledgement without an applied take or when the handoff RPC refuses', async () => {
  configure();
  // Applied take, but nothing to acknowledge: the response is exactly the take outcome.
  let s = stubs({
    rpc: name => name === 'whatsapp_chat_command' ? { data: { event_id: 'crm-t', body: takeBody, reused: false }, error: null } : { data: null, error: { code: 'P0001', message: 'no_open_handoff' } },
    bot: () => reply(200, { result: 'applied', ownership_version: 1 }),
  });
  let response = await chat({ opportunity_id: op, action: 'take' });
  assert.deepEqual(await response.json(), { event_id: 'crm-t', type: 'chat.take', status: 'applied', http_status: 200, error_code: null, holder_crm_seller_id: null, ownership_version: 1, owner: 'human' });
  assert.equal(s.botCalls().length, 1);
  assert.deepEqual(s.rpcCalls.map(c => c.name), ['whatsapp_chat_command', 'whatsapp_handoff_command']);
  // A rejected take and an applied release never try to acknowledge.
  for (const [action, botReply] of [['take', reply(409, { error: 'ownership_conflict' })], ['release', reply(200, { result: 'applied', ownership_version: 2 })]]) {
    s = stubs({ rpc: () => ({ data: { event_id: 'crm-t', body: takeBody, reused: false }, error: null }), bot: () => botReply });
    if (action === 'release') types['crm-t'] = 'chat.release';
    response = await chat({ conversation_id: 'wa-chat', action });
    assert.equal((await response.json()).acknowledgement, undefined, action);
    assert.deepEqual(s.rpcCalls.map(c => c.name), ['whatsapp_conversation_chat_command'], action);
  }
  types['crm-t'] = 'chat.take';
});
