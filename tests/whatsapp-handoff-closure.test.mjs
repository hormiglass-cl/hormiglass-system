import test from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { readFileSync, existsSync } from 'node:fs';
import ts from 'typescript';
registerHooks({
  resolve(s, c, next) {
    if (s === 'server-only') return { url: 'data:text/javascript,export{}', shortCircuit: true };
    if (s === 'next/headers') return { url: 'data:text/javascript,export const cookies=async()=>({getAll:()=>[],set(){}})', shortCircuit: true };
    // after(): queued until the test runs it, the way Next runs it once the response is sent.
    if (s === 'next/server') return { url: 'data:text/javascript,export const after=cb=>(globalThis.__after??=[]).push(cb)', shortCircuit: true };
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
const { POST: messagePOST } = await import('../app/api/integrations/whatsapp/messages/route.ts');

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
      // S5 (chat ownership): a legacy conversation's resolve first offers its chat back to the bot.
      const release = { name: 'whatsapp_resolve_release', args: { p_conversation_id: 'wa-chat' } };
      assert.deepEqual(s.rpcCalls, payload.conversation_id && payload.action === 'resolve' ? [release, call] : [call]);
      assert.equal(s.fetches.length, 0, 'refused commands send nothing');
    }
  }
});

const resolveBody = `{"schema_version":1,"protocol_revision":"1.2","event_id":"crm-r","type":"handoff.resolved","occurred_at":"2026-11-24T12:00:00Z","data":{"handoff_id":"wa-h1","crm_seller_id":"${seller}"}}`;
const releaseBody = `{"schema_version":1,"protocol_revision":"1.2","event_id":"crm-l","type":"chat.release","occurred_at":"2026-11-24T12:00:00Z","data":{"conversation_id":"wa-chat","crm_seller_id":"${seller}","ownership_version":2}}`;
test('chat ownership S5: resolving a legacy case sends its prepared chat release before the resolve, even if the bot refuses it', async () => {
  configure();
  for (const [releaseStatus, releaseReply] of [[200, { result: 'applied', ownership_version: 3 }], [409, { error: 'ownership_conflict' }]]) {
    const s = stubs({
      rpc: name => name === 'whatsapp_resolve_release' ? { data: { event_id: 'crm-l', body: releaseBody, reused: false }, error: null }
        : { data: { event_id: 'crm-r', body: resolveBody, reused: false }, error: null },
      bot: init => JSON.parse(init.body).type === 'chat.release' ? reply(releaseStatus, releaseReply) : reply(200, { result: 'applied' }),
    });
    const response = await handoff({ conversation_id: 'wa-chat', action: 'resolve' });
    assert.equal(response.status, 200);
    assert.equal((await response.json()).type, 'handoff.resolved');
    assert.deepEqual(s.botCalls().map(call => JSON.parse(call.init.body).type), ['chat.release', 'handoff.resolved']);
    const recorded = s.fetches.filter(f => f.target.endsWith('/whatsapp_chat_command_result')).map(f => JSON.parse(f.init.body).p_event_id);
    assert.deepEqual(recorded, ['crm-l', 'crm-r']);
  }
});

test('chat ownership S5: nothing to release (or a refused release) leaves the resolve unchanged; acknowledgements never release', async () => {
  configure();
  for (const release of [{ data: null, error: null }, { data: null, error: { code: 'P0001', message: 'forbidden' } }]) {
    const s = stubs({ rpc: name => name === 'whatsapp_resolve_release' ? release : { data: { event_id: 'crm-r', body: resolveBody, reused: false }, error: null },
      bot: () => reply(200, { result: 'applied' }) });
    const response = await handoff({ conversation_id: 'wa-chat', action: 'resolve' });
    assert.equal(response.status, 200);
    assert.deepEqual(s.botCalls().map(call => JSON.parse(call.init.body).type), ['handoff.resolved']);
  }
  const s = stubs({ rpc: () => ({ data: { event_id: 'crm-a', body: ackBody, reused: false }, error: null }), bot: () => reply(200, { result: 'applied' }) });
  await handoff({ conversation_id: 'wa-chat', action: 'acknowledge' });
  await handoff({ opportunity_id: op, action: 'resolve' });
  assert.ok(s.rpcCalls.every(call => call.name !== 'whatsapp_resolve_release'));
});

const guardedRequests = [
  [{ conversation_id: 'wa-chat', action: 'acknowledge' }, 'whatsapp_conversation_handoff_command', { p_conversation_id: 'wa-chat', p_type: 'handoff.acknowledged' }, 'crm-a'],
  [{ opportunity_id: op, action: 'resolve' }, 'whatsapp_handoff_command', { p_opportunity_id: op, p_type: 'handoff.resolved' }, 'crm-r'],
];

test('S3d.2: an expected handoff must be a valid external ID; invalid values do not claim or send', async () => {
  configure();
  for (const expected_handoff_id of [null, 1, {}, '', 'wa case', 'wa-h1\n', 'a'.repeat(129)]) {
    const s = stubs({ rpc: unexpected, bot: unexpected });
    const response = await handoff({ ...guardedRequests[0][0], expected_handoff_id });
    assert.equal(response.status, 400);
    assert.deepEqual(await response.json(), { error: 'invalid_request' });
    assert.deepEqual([s.rpcCalls, s.fetches], [[], []]);
  }
});

test('S3d.2: the selected case is forwarded on either alias; only stored bytes are sent', async () => {
  configure();
  for (const [payload, name, args, event_id] of guardedRequests) {
    const body = ackBody.replace('crm-a', event_id).replace('handoff.acknowledged', args.p_type);
    const s = stubs({ rpc: () => ({ data: { event_id, body, reused: true }, error: null }), bot: () => reply(200, { event_id, result: 'applied' }) });
    const response = await handoff({ ...payload, expected_handoff_id: 'wa-h1' });
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), { event_id, type: args.p_type, status: 'applied', http_status: 200, error_code: null, holder_crm_seller_id: null, ownership_version: 1, owner: 'human' });
    assert.deepEqual(s.rpcCalls, [{ name, args: { ...args, p_expected_handoff_id: 'wa-h1' } }]);
    assert.deepEqual(s.botCalls().map(call => call.init.body), [body]);
    assert.equal(s.fetches.length, 2, 'one bot dispatch and one result recording');
  }
});

test('S3d.2: closed and replaced selections refuse without dispatch, result recording or fallback', async () => {
  configure();
  for (const [payload, name, args] of guardedRequests) {
    for (const [error, status] of [['handoff_changed', 409], ['no_open_handoff', 404], ['forbidden', 403]]) {
      const s = stubs({ rpc: () => ({ data: null, error: { code: 'P0001', message: error } }), bot: unexpected });
      const response = await handoff({ ...payload, expected_handoff_id: 'wa-h1' });
      assert.equal(response.status, status);
      assert.equal(response.headers.get('Cache-Control'), 'no-store');
      assert.deepEqual(await response.json(), { error });
      assert.deepEqual(s.rpcCalls, [{ name, args: { ...args, p_expected_handoff_id: 'wa-h1' } }]);
      assert.deepEqual(s.fetches, []);
    }
  }
});

test('S3d.3: the explicit linked pair requires an expected ID and stale requests never fall back', async () => {
  configure();
  const pair = { opportunity_id: op, conversation_id: 'episode-b', action: 'resolve' };
  for (const extra of [{}, { expected_handoff_id: null }, { expected_handoff_id: 'a\n' },
    { expected_handoff_id: 'case-a', contact_id: 'contact' }, { expected_handoff_id: 'case-a', conversation_id: 'bad episode' },
    { expected_handoff_id: 'case-a', opportunity_id: 'bad uuid' }]) {
    const s = stubs({ rpc: unexpected, bot: unexpected });
    const response = await handoff({ ...pair, ...extra });
    assert.equal(response.status, 400);
    assert.deepEqual(await response.json(), { error: 'invalid_request' });
    assert.deepEqual([s.rpcCalls, s.fetches], [[], []]);
  }
  const generic = stubs({ rpc: unexpected, bot: unexpected });
  for (const unrelated of [await chat({ ...pair, action: 'take' }),
    await messagePOST(request('messages', { opportunity_id: op, conversation_id: pair.conversation_id, client_message_id: seller, text: 'hola' }))]) {
    assert.equal(unrelated.status, 400);
    assert.deepEqual(await unrelated.json(), { error: 'invalid_request' });
  }
  assert.deepEqual([generic.rpcCalls, generic.fetches], [[], []]);

  for (const [expected, error, status] of [['case-a', 'handoff_changed', 409], ['old-case-b', 'handoff_changed', 409],
    ['case-b', 'forbidden', 403], ['case-b', 'no_open_handoff', 404]]) {
    const s = stubs({ rpc: () => ({ data: null, error: { code: 'P0001', message: error } }), bot: unexpected });
    const response = await handoff({ ...pair, expected_handoff_id: expected });
    assert.equal(response.status, status);
    assert.equal(response.headers.get('Cache-Control'), 'no-store');
    assert.deepEqual(await response.json(), { error });
    assert.deepEqual(s.rpcCalls, [{ name: 'whatsapp_episode_handoff_command', args: { p_opportunity_id: op,
      p_conversation_id: 'episode-b', p_type: 'handoff.resolved', p_expected_handoff_id: expected } }]);
    assert.deepEqual(s.fetches, [], 'no sender or result RPC');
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

// R4-001/R4-002: the take answers at once; the queued acknowledgement is sent after the response.
const runAfter = async () => { const callbacks = (globalThis.__after ?? []).splice(0); for (const cb of callbacks) await cb(); };
function captureErrors() {
  const logged = []; const original = console.error;
  console.error = (...args) => logged.push(args);
  return { logged, restore: () => { console.error = original; } };
}
const takeOutcome = { event_id: 'crm-t', type: 'chat.take', status: 'applied', http_status: 200, error_code: null, holder_crm_seller_id: null, ownership_version: 1, owner: 'human' };
const takeAndAck = ackReply => ({
  rpc: name => ({ data: /chat_command$/.test(name) ? { event_id: 'crm-t', body: takeBody, reused: false } : { event_id: 'crm-a', body: ackBody, reused: true }, error: null }),
  bot: init => JSON.parse(init.body).type === 'chat.take' ? reply(200, { result: 'applied', ownership_version: 1 }) : ackReply(),
});
test.beforeEach(() => { globalThis.__after = []; });

test('R4-001: an applied chat.take answers with the pre-T3 outcome before the acknowledgement is sent', async () => {
  configure();
  const errors = captureErrors();
  try {
    const s = stubs(takeAndAck(() => reply(200, { result: 'applied' })));
    const response = await chat({ conversation_id: 'wa-chat', action: 'take' });
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), takeOutcome, 'exactly the take outcome, no acknowledgement key');
    assert.deepEqual(s.rpcCalls.map(c => c.name), ['whatsapp_conversation_chat_command'], 'nothing acknowledged before the response');
    assert.equal(s.botCalls().length, 1);
    assert.equal(globalThis.__after.length, 1, 'one send scheduled after the response');
    await runAfter();
    assert.deepEqual(s.rpcCalls, [
      { name: 'whatsapp_conversation_chat_command', args: { p_conversation_id: 'wa-chat', p_type: 'chat.take' } },
      { name: 'whatsapp_conversation_handoff_command', args: { p_conversation_id: 'wa-chat', p_type: 'handoff.acknowledged' } },
    ]);
    assert.deepEqual(s.botCalls().map(c => c.init.body), [takeBody, ackBody]);
    assert.deepEqual(s.fetches.filter(f => f.target !== url).map(f => JSON.parse(f.init.body).p_event_id), ['crm-t', 'crm-a']);
    assert.deepEqual(errors.logged, [], 'an applied acknowledgement logs nothing');
  } finally { errors.restore(); }
});

test('R4-002: the after-response acknowledgement logs rejections, retries left pending, refusals and failures with ids and codes only', async () => {
  configure();
  const errors = captureErrors();
  try {
    const cases = [
      [takeAndAck(() => reply(409, { error: 'invalid_transition', detail: 'Hola cliente' })), { take_event_id: 'crm-t', event_id: 'crm-a', status: 'rejected', error_code: 'invalid_transition' }],
      [takeAndAck(() => reply(503, {})), { take_event_id: 'crm-t', event_id: 'crm-a', status: 'retryable', error_code: null }],
      [{ ...takeAndAck(unexpected), rpc: name => /chat_command$/.test(name) ? { data: { event_id: 'crm-t', body: takeBody, reused: false }, error: null } : { data: null, error: { code: 'P0001', message: 'command_in_progress' } } }, { take_event_id: 'crm-t', error_code: 'command_in_progress' }],
      [{ ...takeAndAck(unexpected), rpc: name => { if (/chat_command$/.test(name)) return { data: { event_id: 'crm-t', body: takeBody, reused: false }, error: null }; throw new Error('Hola cliente'); } }, { take_event_id: 'crm-t', error_code: 'acknowledgement_failed' }],
    ];
    for (const [setup, expected] of cases) {
      errors.logged.length = 0;
      stubs(setup);
      assert.deepEqual(await (await chat({ conversation_id: 'wa-chat', action: 'take' })).json(), takeOutcome);
      await runAfter();
      assert.deepEqual(errors.logged, [['WhatsApp handoff acknowledgement after chat.take', expected]], JSON.stringify(expected));
      assert.ok(!JSON.stringify(errors.logged).includes('Hola'), 'no message text or payload');
    }
    // The recording fails: the queued row stays sending and is logged as unrecorded.
    errors.logged.length = 0;
    stubs(takeAndAck(() => reply(200, { result: 'applied' })));
    await chat({ conversation_id: 'wa-chat', action: 'take' });
    const store = globalThis.fetch;
    globalThis.fetch = async (target, init) => String(target) === url || JSON.parse(init.body).p_event_id === 'crm-t' ? store(target, init) : reply(500, {});
    await runAfter();
    assert.deepEqual(errors.logged, [['WhatsApp handoff acknowledgement after chat.take', { take_event_id: 'crm-t', event_id: 'crm-a', error_code: 'result_unrecorded' }]]);
  } finally { errors.restore(); }
});

test('R4-002: nothing to acknowledge is not an error, and only an applied take schedules a send', async () => {
  configure();
  const errors = captureErrors();
  const original = types['crm-t'];
  try {
    for (const code of ['no_open_handoff', 'already_acknowledged']) {
      const s = stubs({ rpc: name => name === 'whatsapp_chat_command' ? { data: { event_id: 'crm-t', body: takeBody, reused: false }, error: null } : { data: null, error: { code: 'P0001', message: code } }, bot: () => reply(200, { result: 'applied', ownership_version: 1 }) });
      assert.deepEqual(await (await chat({ opportunity_id: op, action: 'take' })).json(), takeOutcome);
      await runAfter();
      assert.deepEqual(s.rpcCalls.map(c => c.name), ['whatsapp_chat_command', 'whatsapp_handoff_command']);
      assert.equal(s.botCalls().length, 1);
    }
    assert.deepEqual(errors.logged, []);
    // A rejected take and an applied release never try to acknowledge.
    for (const [action, botReply] of [['take', reply(409, { error: 'ownership_conflict' })], ['release', reply(200, { result: 'applied', ownership_version: 2 })]]) {
      const s = stubs({ rpc: () => ({ data: { event_id: 'crm-t', body: takeBody, reused: false }, error: null }), bot: () => botReply });
      if (action === 'release') types['crm-t'] = 'chat.release';
      const body = await (await chat({ conversation_id: 'wa-chat', action })).json();
      assert.equal(Object.hasOwn(body, 'acknowledgement'), false, action);
      assert.equal(globalThis.__after.length, 0, action);
      assert.deepEqual(s.rpcCalls.map(c => c.name), ['whatsapp_conversation_chat_command'], action);
    }
  } finally {
    types['crm-t'] = original;
    errors.restore();
  }
});
