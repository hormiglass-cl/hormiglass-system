import test from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { readFileSync, existsSync } from 'node:fs';
import ts from 'typescript';
import { createHmac } from 'node:crypto';
registerHooks({
  resolve(s, c, next) {
    if (s === 'server-only') return { url: 'data:text/javascript,export{}', shortCircuit: true };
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
const { POST } = await import('../app/api/integrations/whatsapp/events/route.ts');
const secret = 'local-test-only-shared-secret-32-bytes';
const url = 'https://whbqrracrxmeuyerrbdg.supabase.co';
const seller = '10000000-0000-4000-8000-000000000001';
const opportunity = '20000000-0000-4000-8000-000000000001';
const omit = (o, keys) => Object.fromEntries(Object.entries(o).filter(([k]) => !keys.includes(k)));

// 1.3 envelopes (revision 1.3: contact_id on every event; contact.* carry no conversation_id).
const e13 = (type, data, conversation = 'wa-t-conversation-1') => ({ schema_version: 1, protocol_revision: '1.3', event_id: 'evt-13', type,
  contact_id: 'wa-t-contact-1', ...(conversation ? { conversation_id: conversation } : {}), data });
const upserted = (data = {}) => e13('contact.upserted', { revision: 1, phone: '+56977776666', name: 'Carla', ...data }, null);
const state = (data = {}) => e13('contact.state', { state_version: 7, state: 'qualifying', progress: 40, stage: 'quantity', conversation_id: 'wa-t-conversation-1', changed_at: '2026-11-26T15:00:00Z', ...data }, null);
const lead = (data = {}) => e13('lead.qualified', { lead_id: 'lead-1', revision: 1, phone: '+56977776666', name: 'Carla', crm_seller_id: seller, title: 'Ventana', requirement: 'Ventana 1x1', ...data });
const message = (data = {}) => e13('message.new', { message_id: 'msg-1', direction: 'inbound', text: 'Hola', sent_at: '2026-10-01T12:00:00Z', sender: 'customer', ...data });
const handoff = (data = {}) => e13('handoff.created', { handoff_id: 'hand-1', kind: 'commercial', area: 'sales', reason: 'human_requested', priority: 'alta', description: 'Wants a person', crm_seller_id: seller, phone: '+56977776666', ...data });

function configure() {
  for (const k of Object.keys(process.env)) if (k.startsWith('WHATSAPP_EVENTS_')) delete process.env[k];
  Object.assign(process.env, { WHATSAPP_EVENTS_ENABLED: 'true', WHATSAPP_EVENTS_SUPABASE_URL: url, WHATSAPP_EVENTS_SERVICE_ROLE_KEY: 'local-test-service-key', WHATSAPP_EVENTS_HMAC_SECRET: secret });
}
function req(body) {
  const raw = JSON.stringify(body); const timestamp = String(Math.floor(Date.now() / 1000));
  const sig = createHmac('sha256', secret).update(`${timestamp}.`).update(raw).digest('hex');
  return new Request('https://crm.test/api/integrations/whatsapp/events', { method: 'POST', headers: { 'content-type': 'application/json', 'x-whatsapp-timestamp': timestamp, 'x-whatsapp-signature': `v1=${sig}` }, body: raw });
}
let calls; let reply;
const originalFetch = globalThis.fetch;
test.beforeEach(() => { configure(); calls = []; reply = null; globalThis.fetch = async (...args) => { calls.push(args); return reply(JSON.parse(args[1].body).p_event); }; });
test.afterEach(() => { globalThis.fetch = originalFetch; });
async function accepted(event, result) {
  calls = []; reply = () => Response.json(result);
  const response = await POST(req(event));
  assert.equal(response.status, 200, JSON.stringify(event));
  assert.deepEqual(await response.json(), result);
  assert.equal(calls.length, 1);
  assert.deepEqual(JSON.parse(calls[0][1].body).p_event, event, 'the event reaches the RPC unchanged');
}
async function rejected(event, status = 400, error = 'invalid_event') {
  calls = [];
  const response = await POST(req(event));
  assert.equal(response.status, status, JSON.stringify(event));
  assert.deepEqual(await response.json(), { error });
}

test('1.3 contact.upserted: accepted with phone and optional or null name; results applied, ignored_stale, duplicate', async () => {
  for (const result of ['applied', 'ignored_stale', 'duplicate']) await accepted(upserted(), { event_id: 'evt-13', result });
  await accepted(upserted({ name: null }), { event_id: 'evt-13', result: 'applied' });
  await accepted({ ...upserted(), data: omit(upserted().data, ['name']) }, { event_id: 'evt-13', result: 'applied' });
  for (const event of [upserted({ phone: '977776666' }), upserted({ revision: 0 }), upserted({ name: 'n'.repeat(201) }), upserted({ email: 'x' }),
    { ...upserted(), conversation_id: 'wa-t-conversation-1' }]) await rejected(event);
  assert.equal(calls.length, 0);
});

test('1.3 contact.state: states, progress 0–100, snake_case stage (unknown ids accepted), nullable episode', async () => {
  for (const s of ['ready_to_quote', 'handed_off', 'seller_held', 'qualifying', 'idle']) await accepted(state({ state: s }), { event_id: 'evt-13', result: 'applied' });
  await accepted(state({ stage: 'brand_new_stage', progress: 100 }), { event_id: 'evt-13', result: 'ignored_stale' });
  await accepted(state({ state: 'idle', progress: null, stage: null, conversation_id: null }), { event_id: 'evt-13', result: 'applied' });
  for (const event of [state({ state: 'sleeping' }), state({ progress: 101 }), state({ progress: 4.5 }), state({ stage: 'Bad Stage' }),
    state({ changed_at: '2026-11-26' }), state({ state_version: 0 }), state({ extra: 1 }), { ...state(), conversation_id: 'wa-t-conversation-1' }]) await rejected(event);
});

test('1.3 envelope: contact_id required and valid; conversation_id required except on contact.*; unknown revisions stay rejected', async () => {
  const noContact = omit(message(), ['contact_id']);
  const noConversation = omit(message(), ['conversation_id']);
  for (const event of [noContact, { ...message(), contact_id: 'not valid!' }, noConversation, { ...message(), extra: 1 },
    { ...message(), protocol_revision: '1.4' }, { ...message(), type: 'contact.deleted' }]) await rejected(event);
});

test('1.3 contact_mismatch from the RPC is a 422', async () => {
  reply = () => Response.json({ code: 'P0001', message: 'contact_mismatch' }, { status: 400 });
  await rejected(message(), 422, 'contact_mismatch');
});

test('1.3 opportunity_closed from the RPC is a 409 (non-retryable)', async () => {
  reply = () => Response.json({ code: 'P0001', message: 'opportunity_closed' }, { status: 400 });
  await rejected(lead({ crm_opportunity_id: opportunity }), 409, 'opportunity_closed');
});

test('1.3 lead.qualified: live and historical open answer as 1.2; closed ones answer "historical" with null ids', async () => {
  const created = { event_id: 'evt-13', crm_customer_id: seller, crm_opportunity_id: opportunity, status: 'created' };
  await accepted(lead(), created);
  await accepted(lead({ historical: true, outcome: 'open' }), created);
  for (const outcome of ['won', 'lost']) {
    const event = lead({ historical: true, outcome, closed_at: '2026-10-15T10:00:00Z' });
    await accepted(event, { event_id: 'evt-13', status: 'historical', crm_customer_id: null, crm_opportunity_id: null });
    await accepted(event, { event_id: 'evt-13', status: 'duplicate', crm_customer_id: null, crm_opportunity_id: null });
    reply = () => Response.json({ event_id: 'evt-13', status: 'historical', crm_customer_id: seller, crm_opportunity_id: opportunity });
    const response = await POST(req(event)); assert.equal(response.status, 503, 'a closed lead never answers with CRM ids');
  }
  for (const event of [lead({ outcome: 'open' }), lead({ historical: true }), lead({ historical: true, outcome: 'lost' }),
    lead({ historical: true, outcome: 'open', closed_at: '2026-10-15T10:00:00Z' }), lead({ historical: false, outcome: 'open' }),
    lead({ historical: true, outcome: 'won', closed_at: '2026-02-30T10:00:00Z' }), lead({ historical: true, outcome: 'cancelled', closed_at: '2026-10-15T10:00:00Z' }),
    lead({ crm_seller_id: 'not-a-uuid' })]) await rejected(event);
});

test('1.3 handoff.created: resolved history waives routing and answers "historical"; without resolved_at the 1.2d rules apply', async () => {
  const routed = { event_id: 'evt-13', external_handoff_id: 'hand-1', crm_case_id: null, crm_opportunity_id: null, status: 'pending_association', routing_status: 'routed' };
  await accepted(handoff(), routed);
  await accepted(handoff({ historical: true }), routed);
  const noRouting = omit(handoff().data, ['crm_seller_id', 'phone']);
  const resolved = { ...handoff(), data: { ...noRouting, historical: true, resolved_at: '2026-10-16T10:00:00Z' } };
  await accepted(resolved, { event_id: 'evt-13', external_handoff_id: 'hand-1', crm_case_id: null, crm_opportunity_id: null, status: 'historical' });
  await accepted({ ...resolved, data: { ...resolved.data, crm_opportunity_id: opportunity } }, { event_id: 'evt-13', external_handoff_id: 'hand-1', crm_case_id: null, crm_opportunity_id: opportunity, status: 'historical' });
  for (const event of [{ ...handoff(), data: { ...noRouting, historical: true } }, { ...resolved, data: { ...resolved.data, historical: undefined } },
    handoff({ resolved_at: '2026-10-16T10:00:00Z' }), { ...resolved, data: { ...resolved.data, resolved_at: 'yesterday' } },
    { ...resolved, data: { ...resolved.data, priority: 'high' } }, message({ resolved_at: '2026-10-16T10:00:00Z', historical: true })]) await rejected(JSON.parse(JSON.stringify(event)));
});

test('1.3 message.new: historical true accepted, any other historical value or field rejected', async () => {
  const created = { event_id: 'evt-13', crm_message_id: seller, status: 'created' };
  await accepted(message(), created);
  await accepted(message({ historical: true }), created);
  for (const event of [message({ historical: false }), message({ historical: 'true' }), message({ outcome: 'won' }), message({ sender: 'robot' })]) await rejected(event);
});

test('1.3 ownership events answer as 1.2 (same-version checks included)', async () => {
  const taken = e13('ownership.taken', { version: 12, crm_seller_id: seller, source: 'crm' });
  await accepted(taken, { event_id: 'evt-13', ownership_version: 12, owner: 'human', crm_seller_id: seller, source: 'crm' });
  reply = () => Response.json({ event_id: 'evt-13', ownership_version: 12, owner: 'human', crm_seller_id: seller, source: 'clickup' });
  calls = []; assert.equal((await POST(req(taken))).status, 503, 'equal version with another source is invalid');
  await rejected(e13('ownership.taken', { version: 12, crm_seller_id: seller, source: 'crm', historical: true }));
});

test('previous behavior: 1.2 events without contact_id keep their rules; contact_id is rejected outside 1.3', async () => {
  const e12 = { schema_version: 1, protocol_revision: '1.2', event_id: 'evt-12', type: 'message.new', conversation_id: 'chat-1', data: { message_id: 'm', direction: 'inbound', text: 'Hola', sent_at: '2026-10-01T12:00:00Z', sender: 'customer' } };
  await accepted(e12, { event_id: 'evt-12', crm_message_id: seller, status: 'created' });
  await rejected({ ...e12, contact_id: 'wa-t-contact-1' });
  await rejected({ ...e12, data: { ...e12.data, historical: true } });
  await rejected({ ...e12, type: 'contact.upserted', data: { revision: 1, phone: '+56977776666' } });
});
