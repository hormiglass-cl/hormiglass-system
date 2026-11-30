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
const { POST } = await import('../app/api/integrations/whatsapp/contact-opportunity/route.ts');
const { validEvent } = await import('../lib/integrations/whatsapp/events.ts');

const secret = 'crm-to-bot-local-test-secret-32-bytes!';
const inbound = 'bot-to-crm-local-test-secret-32-bytes!!';
const url = 'https://bot.test/webhook/crm-events';
const devUrl = 'https://whbqrracrxmeuyerrbdg.supabase.co';
const op = '00000000-0000-4000-8000-000000000001';
const body = `{"schema_version":1,"protocol_revision":"1.3","event_id":"crm-1","type":"contact.opportunity_linked","occurred_at":"2026-11-27T12:00:00Z","data":{"contact_id":"wa:1","crm_opportunity_id":"${op}","crm_seller_id":"00000000-0000-4000-8000-000000000002"}}`;
const reply = (status, json) => new Response(JSON.stringify(json), { status, headers: { 'content-type': 'application/json' } });
const form = { action: 'create', conversation_id: 'wa-chat:1', title: 'Ventanal living', sale_type: 'Suministro', modality: 'instalacion', due_date: '2026-12-15' };
function configure(extra = {}) {
  for (const k of Object.keys(process.env)) if (k.startsWith('WHATSAPP_')) delete process.env[k];
  Object.assign(process.env, { WHATSAPP_EVENTS_ENABLED: 'true', WHATSAPP_EVENTS_SUPABASE_URL: devUrl, WHATSAPP_EVENTS_SERVICE_ROLE_KEY: 'local-test-service-key', WHATSAPP_EVENTS_HMAC_SECRET: inbound, NEXT_PUBLIC_SUPABASE_URL: devUrl, WHATSAPP_CRM_EVENTS_URL: url, WHATSAPP_CRM_EVENTS_SECRET: secret, ...extra });
}
const post = payload => POST(new Request('https://crm.test/api/integrations/whatsapp/contact-opportunity', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(payload) }));
// The result RPC stub answers like whatsapp_chat_command_result does for contact.opportunity_linked.
function stubs({ rpc, bot, record }) {
  const rpcCalls = []; const fetches = [];
  globalThis.__supabaseStub = () => ({ rpc: async (name, args) => { rpcCalls.push({ name, args }); return rpc(name, args); } });
  globalThis.fetch = async (target, init) => {
    fetches.push({ target: String(target), init });
    if (String(target) === url) return bot(init);
    const args = JSON.parse(init.body);
    if (record) return record(args);
    const status = args.p_http_status === 200 ? 'applied' : args.p_http_status === null || args.p_http_status === 503 ? 'retryable' : 'rejected';
    return reply(200, { event_id: args.p_event_id, type: 'contact.opportunity_linked', status, http_status: args.p_http_status, error_code: args.p_response?.error ?? null, holder_crm_seller_id: null, ownership_version: 0, owner: 'bot' });
  };
  return { rpcCalls, fetches };
}
const created = { data: { opportunity_id: op, code: `OP-WA-${op}`, event_id: 'crm-1', body, reused: false }, error: null };
const originalFetch = globalThis.fetch;
test.afterEach(() => { globalThis.fetch = originalFetch; });

test('S3c: answers 503 when commands are off, before any session or network work', async () => {
  configure({ WHATSAPP_CRM_EVENTS_URL: '' });
  const s = stubs({ rpc: () => { throw new Error('unexpected'); }, bot: () => { throw new Error('unexpected'); } });
  const response = await post(form);
  assert.equal(response.status, 503); assert.deepEqual(await response.json(), { error: 'chat_commands_unavailable' });
  assert.equal(s.rpcCalls.length + s.fetches.length, 0);
});

test('S3c: rejects invalid input without calling the database', async () => {
  configure();
  for (const bad of [{}, { ...form, action: 'delete' }, { ...form, conversation_id: 'bad id' }, { ...form, title: '  ' }, { ...form, title: 'x'.repeat(201) },
    { ...form, modality: 'otra' }, { ...form, due_date: '15-12-2026' }, { ...form, due_date: '2026-02-30' }, { ...form, sale_type: 3 },
    { action: 'resend', opportunity_id: 'x' }, { action: 'resend', opportunity_id: op, conversation_id: 'wa-chat:1' }]) {
    const s = stubs({ rpc: () => { throw new Error('unexpected'); }, bot: () => { throw new Error('unexpected'); } });
    const response = await post(bad);
    assert.equal(response.status, 400, JSON.stringify(bad)); assert.deepEqual(await response.json(), { error: 'invalid_request' });
    assert.equal(s.rpcCalls.length + s.fetches.length, 0);
  }
});

test('S3c: maps database refusals to HTTP statuses and sends nothing', async () => {
  configure();
  for (const [code, status] of [['forbidden', 403], ['anon', 403], ['contact_not_linked', 404], ['opportunity_exists', 409], ['ambiguous_customer', 409],
    ['phone_required', 422], ['rut_required', 422], ['invalid_title', 400], ['other', 500]]) {
    const s = stubs({ rpc: () => ({ data: null, error: code === 'anon' ? { code: '42501', message: 'permission denied' } : { code: 'P0001', message: code } }), bot: () => { throw new Error('unexpected'); } });
    const response = await post(form);
    assert.equal(response.status, status, code);
    assert.deepEqual(await response.json(), { error: status === 500 ? 'command_failed' : code === 'anon' ? 'forbidden' : code });
    assert.equal(s.fetches.length, 0);
  }
});

test('S3c: creates through the user-session RPC, sends the stored bytes and records the result', async () => {
  configure();
  const s = stubs({ rpc: () => created, bot: () => reply(200, { result: 'applied' }) });
  const response = await post({ ...form, title: '  Ventanal living ' });
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { opportunity_id: op, code: `OP-WA-${op}`, notice: { status: 'applied', http_status: 200, error_code: null } });
  assert.deepEqual(s.rpcCalls, [{ name: 'whatsapp_contact_opportunity_create', args: { p_conversation_id: 'wa-chat:1', p_title: 'Ventanal living', p_sale_type: 'Suministro', p_modality: 'instalacion', p_due_date: '2026-12-15' } }]);
  const [bot, result] = s.fetches;
  assert.equal(bot.target, url); assert.equal(bot.init.body, body, 'exact stored bytes');
  assert.match(bot.init.headers['X-CRM-Signature'], /^v1=[a-f0-9]{64}$/);
  assert.equal(result.target, `${devUrl}/rest/v1/rpc/whatsapp_chat_command_result`);
  assert.equal(result.init.headers.Authorization, 'Bearer local-test-service-key');
  assert.deepEqual(JSON.parse(result.init.body), { p_event_id: 'crm-1', p_http_status: 200, p_response: { result: 'applied' }, p_attempts: 1 });
  const optional = stubs({ rpc: () => created, bot: () => reply(200, { result: 'duplicate' }) });
  assert.equal((await post({ ...form, sale_type: undefined, due_date: null })).status, 200);
  assert.deepEqual(optional.rpcCalls[0].args, { p_conversation_id: 'wa-chat:1', p_title: 'Ventanal living', p_sale_type: null, p_modality: 'instalacion', p_due_date: null });
});

test('S3c: the opportunity is kept when the bot refuses or is unreachable; the notice says so', async () => {
  configure();
  for (const [bot, notice] of [
    [() => reply(409, { error: 'identity_conflict' }), { status: 'rejected', http_status: 409, error_code: 'identity_conflict' }],
    [() => reply(422, { error: 'unknown_contact' }), { status: 'rejected', http_status: 422, error_code: 'unknown_contact' }],
    [() => reply(503, { error: 'unavailable' }), { status: 'retryable', http_status: 503, error_code: 'unavailable' }],
    [() => { throw new TypeError('offline'); }, { status: 'retryable', http_status: null, error_code: null }],
  ]) {
    stubs({ rpc: () => created, bot });
    const response = await post(form);
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), { opportunity_id: op, code: `OP-WA-${op}`, notice });
  }
  stubs({ rpc: () => created, bot: () => reply(200, { result: 'applied' }), record: () => reply(500, { message: 'db down' }) });
  assert.deepEqual(await (await post(form)).json(), { opportunity_id: op, code: `OP-WA-${op}`, notice: { status: 'unrecorded', http_status: null, error_code: 'result_unrecorded' } });
});

test('S3c: resend reuses the stored event and maps its refusals', async () => {
  configure();
  const s = stubs({ rpc: () => ({ data: { opportunity_id: op, event_id: 'crm-1', body, reused: true }, error: null }), bot: () => reply(200, { result: 'duplicate' }) });
  const response = await post({ action: 'resend', opportunity_id: op });
  assert.deepEqual(await response.json(), { opportunity_id: op, notice: { status: 'applied', http_status: 200, error_code: null } });
  assert.deepEqual(s.rpcCalls, [{ name: 'whatsapp_contact_opportunity_notice', args: { p_opportunity_id: op } }]);
  assert.equal(s.fetches[0].init.body, body);
  for (const [code, status] of [['nothing_to_resend', 409], ['command_in_progress', 409], ['forbidden', 403]]) {
    const refused = stubs({ rpc: () => ({ data: null, error: { code: 'P0001', message: code } }), bot: () => { throw new Error('unexpected'); } });
    const answer = await post({ action: 'resend', opportunity_id: op });
    assert.equal(answer.status, status); assert.deepEqual(await answer.json(), { error: code });
    assert.equal(refused.fetches.length, 0);
  }
});

const existingLink = { action: 'link_existing', contact_id: 'wa:1', conversation_id: 'wa-chat:1', opportunity_id: op };
const listCandidates = { action: 'link_candidates', contact_id: 'wa:1', conversation_id: 'wa-chat:1' };

test('existing opportunity: a scoped picker reads without dispatching anything', async () => {
  configure();
  const opportunities = [{ opportunity_id: op, code: 'OP-42', title: 'Existing sale' }];
  const s = stubs({ rpc: () => ({ data: opportunities }), bot: () => { throw new Error('unexpected dispatch'); } });
  const answer = await post(listCandidates);
  assert.equal(answer.status, 200);
  assert.deepEqual(await answer.json(), { opportunities });
  assert.deepEqual(s.rpcCalls, [{ name: 'whatsapp_existing_opportunity_candidates', args: { p_contact_id: 'wa:1', p_conversation_id: 'wa-chat:1' } }]);
  assert.equal(s.fetches.length, 0);
});

test('existing opportunity: link uses exactly the selected IDs and returns the actual persisted dispatch receipt', async () => {
  configure();
  const s = stubs({ rpc: () => created, bot: () => reply(200, { result: 'applied' }) });
  const answer = await post(existingLink);
  assert.equal(answer.status, 200);
  assert.deepEqual(await answer.json(), { opportunity_id: op, event_id: 'crm-1', bot_result: 'applied',
    notice: { status: 'applied', http_status: 200, error_code: null } });
  assert.deepEqual(s.rpcCalls, [{ name: 'whatsapp_existing_opportunity_link', args: { p_contact_id: 'wa:1', p_conversation_id: 'wa-chat:1', p_opportunity_id: op } }]);
  assert.equal(s.fetches.length, 2);
  assert.equal(s.fetches[0].init.body, body);
  assert.deepEqual(JSON.parse(s.fetches[1].init.body), { p_event_id: 'crm-1', p_http_status: 200, p_response: { result: 'applied' }, p_attempts: 1 });
});

test('existing opportunity: incomplete selection and stale or conflicting links never dispatch', async () => {
  configure();
  const s = stubs({ rpc: () => ({ error: { code: 'P0001', message: 'opportunity_exists' } }), bot: () => { throw new Error('unexpected dispatch'); } });
  for (const payload of [{ ...existingLink, contact_id: undefined }, { ...existingLink, opportunity_id: 'invalid' }, { ...listCandidates, opportunity_id: op }]) {
    const answer = await post(payload);
    assert.equal(answer.status, 400);
    assert.deepEqual(await answer.json(), { error: 'invalid_request' });
  }
  assert.equal(s.rpcCalls.length, 0);
  const answer = await post(existingLink);
  assert.equal(answer.status, 409);
  assert.deepEqual(await answer.json(), { error: 'opportunity_exists' });
  assert.equal(s.rpcCalls.length, 1);
  assert.equal(s.fetches.length, 0);
});

test('S3c: a 1.3 lead.qualified may carry the crm_opportunity_id, except a closed historical lead', () => {
  const lead = data => ({ schema_version: 1, protocol_revision: '1.3', event_id: 'e1', contact_id: 'wa:1', conversation_id: 'wa-chat:1', type: 'lead.qualified',
    data: { lead_id: 'l1', revision: 1, phone: '+56911111111', name: 'N', title: 'T', requirement: 'R', crm_seller_id: op, ...data } });
  assert.equal(validEvent(lead({})), true);
  assert.equal(validEvent(lead({ crm_opportunity_id: op })), true);
  assert.equal(validEvent(lead({ crm_opportunity_id: op, historical: true, outcome: 'open' })), true);
  assert.equal(validEvent(lead({ crm_opportunity_id: 'nope' })), false);
  assert.equal(validEvent(lead({ crm_opportunity_id: op, historical: true, outcome: 'won', closed_at: '2026-11-01T00:00:00Z' })), false);
  const { contact_id: _contact, ...r12 } = { ...lead({ crm_opportunity_id: op }), protocol_revision: '1.2' };
  const { crm_opportunity_id: _opportunity, ...plain } = r12.data;
  assert.equal(validEvent({ ...r12, data: plain }), true, 'control: the 1.2 lead without it is valid');
  assert.equal(validEvent(r12), false, '1.2 is unchanged');
});
