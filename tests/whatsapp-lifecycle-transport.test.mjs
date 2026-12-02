import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { registerHooks } from 'node:module';
import test from 'node:test';
import './helpers/whatsapp-typescript.mjs';

registerHooks({
  resolve(specifier, context, next) {
    if (specifier === 'server-only') return { url: 'data:text/javascript,export{}', shortCircuit: true };
    return next(specifier, context);
  },
});
const { checkOpportunityReopen, sendLifecycleEvent } = await import('../lib/integrations/whatsapp/lifecycle-transport.ts');

const url = 'https://bot.invalid/webhook/crm-events';
const secret = 'synthetic-outbound-signing-secret-000';
const env = { WHATSAPP_CRM_EVENTS_URL: url, WHATSAPP_CRM_EVENTS_SECRET: secret };
const ids = {
  contactId: 'wa-demo-contact-1',
  opportunityId: '10000000-0000-4000-8000-000000000001',
  sellerId: '20000000-0000-4000-8000-000000000002',
};
const checkBody = '{"schema_version":1,"protocol_revision":"1.3","type":"opportunity.reopen_check","data":{"contact_id":"wa-demo-contact-1","crm_opportunity_id":"10000000-0000-4000-8000-000000000001","crm_seller_id":"20000000-0000-4000-8000-000000000002"}}';
const eventBody = `{
  "type": "opportunity.reopened", "event_id": "crm-demo-reopened-3",
  "schema_version": 1, "protocol_revision": "1.3", "occurred_at": "2026-12-03T16:00:00Z",
  "data": { "crm_opportunity_id": "${ids.opportunityId}", "crm_seller_id": "${ids.sellerId}",
            "contact_id": "${ids.contactId}", "opportunity_version": 3 }
}\n`;
const reply = (status, payload) => new Response(JSON.stringify(payload), { status });
const clock = 1_800_000_001_234;

function harness(response, now = clock) {
  const calls = [];
  return { calls, deps: { now: () => now, fetch: async (target, init) => {
    calls.push({ target, init });
    if (typeof response === 'function') return response(init);
    return response;
  } } };
}

function assertSigned(calls, body, now = clock) {
  assert.equal(calls.length, 1);
  const [{ target, init }] = calls;
  const timestamp = String(Math.floor(now / 1000));
  const signature = createHmac('sha256', secret).update(`${timestamp}.`, 'ascii').update(body, 'utf8').digest('hex');
  assert.equal(target, url);
  assert.equal(init.method, 'POST');
  assert.equal(init.redirect, 'error');
  assert.equal(init.cache, 'no-store');
  assert.ok(init.signal instanceof AbortSignal);
  assert.deepEqual(init.headers, { 'Content-Type': 'application/json', 'X-CRM-Timestamp': timestamp, 'X-CRM-Signature': `v1=${signature}` });
  assert.equal(init.body, body);
}

test('S5: sends the exact signed query, ignoring extra input fields, and types only agreed decisions', async () => {
  for (const [payload, result] of [
    [{ eligible: true }, { kind: 'eligible' }],
    ...['contact_mismatch', 'identity_conflict', 'invalid_seller', 'not_reopenable'].map(error =>
      [{ error, eligible: false }, { kind: 'ineligible', reason: error }]),
  ]) {
    const h = harness(reply(200, payload));
    assert.deepEqual(await checkOpportunityReopen(env, { ...ids, eventId: 'not-sent', opportunityVersion: 5 }, h.deps), result);
    assertSigned(h.calls, checkBody);
  }
});

test('S5: fails closed for ambiguous, wrong-status, malformed or over-limit decisions', async () => {
  for (const response of [
    reply(201, { eligible: true }), reply(401, { eligible: true }),
    reply(200, { eligible: 'true' }), reply(200, { eligible: true, error: 'invalid_seller' }),
    reply(200, { eligible: true, seller: 'not disclosed' }), reply(200, { eligible: false }),
    reply(200, { eligible: false, error: 'unexpected' }),
    new Response('{"eligible":false,"eligib\\u006ce":true}'),
    new Response('{"error":"identity_conflict","eligible":false,"error":"invalid_seller"}'),
    new Response('{'), reply(200, [true]), new Response(`{"eligible":true}${' '.repeat(8192)}`),
    reply(503, { error: 'lifecycle_busy', event_id: 'crm-demo-reopened-3' }),
    reply(503, { error: 'lifecycle_busy', extra: 1 }),
  ]) {
    const h = harness(response);
    assert.deepEqual(await checkOpportunityReopen(env, ids, h.deps), { kind: 'unknown', httpStatus: response.status });
    assert.equal(h.calls.length, 1);
  }
  const busy = harness(reply(503, { error: 'lifecycle_busy' }));
  assert.deepEqual(await checkOpportunityReopen(env, ids, busy.deps), { kind: 'transient', httpStatus: 503 });
  assert.equal(busy.calls.length, 1);
});

test('S4/S5: misconfiguration or malformed identifiers make no request', async () => {
  const h = harness(() => { throw new Error('must not fetch'); });
  for (const extra of [
    { WHATSAPP_CRM_EVENTS_URL: undefined }, { WHATSAPP_CRM_EVENTS_URL: 'http://bot.invalid/crm-events' },
    { WHATSAPP_CRM_EVENTS_URL: 'https://user:password@bot.invalid/crm-events' },
    { WHATSAPP_CRM_EVENTS_URL: 'https://bot.invalid/other-handler' },
    { WHATSAPP_CRM_EVENTS_SECRET: 'short' }, { WHATSAPP_EVENTS_HMAC_SECRET: secret },
  ]) {
    assert.deepEqual(await checkOpportunityReopen({ ...env, ...extra }, ids, h.deps), { kind: 'not_sent', reason: 'invalid_config' });
    assert.deepEqual(await sendLifecycleEvent({ ...env, ...extra }, eventBody, h.deps), { kind: 'not_sent', reason: 'invalid_config' });
  }
  for (const input of [{ contactId: 'bad contact' }, { opportunityId: 'wrong' }, { sellerId: null }]) {
    assert.deepEqual(await checkOpportunityReopen(env, { ...ids, ...input }, h.deps), { kind: 'not_sent', reason: 'invalid_input' });
  }
  for (const body of [checkBody, '{}', '{', eventBody.replace('"1.3"', '"1.2"'), eventBody.replace('version": 3', 'version": 0'),
    eventBody.replace('"data": {', '"contact_id": "wrong-root", "data": {')]) {
    assert.deepEqual(await sendLifecycleEvent(env, body, h.deps), { kind: 'not_sent', reason: 'invalid_input' });
  }
  assert.deepEqual(h.calls, []);
});

test('S4: sends immutable stored bytes once; a new call with original bytes only changes the signing headers', async () => {
  const sent = [];
  for (const [index, result] of ['applied', 'duplicate', 'ignored_stale'].entries()) {
    const h = harness(reply(200, { result, ...(index === 1 ? { event_id: 'crm-demo-reopened-3' } : {}) }), clock + 1000 * index);
    const body = index === 2 ? eventBody.replace('opportunity.reopened', 'opportunity.quote_sent').replace('"opportunity_version": 3', '"opportunity_version": 3, "crm_quote_id": "30000000-0000-4000-8000-000000000001"') : eventBody;
    assert.deepEqual(await sendLifecycleEvent(env, body, h.deps), { kind: 'accepted', disposition: result });
    assertSigned(h.calls, body, clock + 1000 * index);
    sent.push(h.calls[0].init);
  }
  assert.equal(sent[0].body, sent[1].body);
  assert.notEqual(sent[0].headers['X-CRM-Signature'], sent[1].headers['X-CRM-Signature']);
});

test('S4/S6: status+code maps to typed outcomes without leaking response details or retrying', async () => {
  for (const [status, payload, outcome] of [
    // Bot-confirmed lifecycle success envelope: result, the same event_id and the same version.
    [200, { result: 'applied', event_id: 'crm-demo-reopened-3', opportunity_version: 3 }, { kind: 'accepted', disposition: 'applied' }],
    [200, { result: 'ignored_stale', event_id: 'crm-demo-reopened-3', opportunity_version: 3 }, { kind: 'accepted', disposition: 'ignored_stale' }],
    ...[2, 4, '3', 3.5, null].map(version =>
      [200, { result: 'applied', event_id: 'crm-demo-reopened-3', opportunity_version: version }, { kind: 'unknown', httpStatus: 200 }]),
    [503, { error: 'opportunity_version_gap', expected_opportunity_version: 1, detail: 'drop' }, { kind: 'version_gap', expectedOpportunityVersion: 1 }],
    [409, { error: 'identity_conflict', crm_opportunity_id: 'drop' }, { kind: 'recoverable', reason: 'identity_conflict' }],
    [422, { error: 'invalid_seller' }, { kind: 'recoverable', reason: 'invalid_seller' }],
    ...[[409, 'event_conflict'], [409, 'opportunity_version_conflict'], [422, 'contact_mismatch'], [422, 'not_reopenable']].map(([status, error]) =>
      [status, { error }, { kind: 'permanent', reason: error }]),
    [422, { error: 'not_reopenable', event_id: 'crm-demo-reopened-3' }, { kind: 'permanent', reason: 'not_reopenable' }],
    [503, { error: 'persistence_unavailable' }, { kind: 'transient', httpStatus: 503 }],
    [503, { error: 'lifecycle_busy', event_id: 'crm-demo-reopened-3' }, { kind: 'transient', httpStatus: 503 }],
    [503, { error: 'lifecycle_busy' }, { kind: 'transient', httpStatus: 503 }],
    [500, {}, { kind: 'transient', httpStatus: 500 }],
    [503, {}, { kind: 'unknown', httpStatus: 503 }],
    [503, { error: 'lifecycle_busy', event_id: 'another' }, { kind: 'unknown', httpStatus: 503 }],
    [422, { error: 'not_reopenable', event_id: 'another' }, { kind: 'unknown', httpStatus: 422 }],
    [503, { error: 'lifecycle_busy', extra: 1 }, { kind: 'unknown', httpStatus: 503 }],
    [503, { error: 'other', expected_opportunity_version: 1 }, { kind: 'unknown', httpStatus: 503 }],
    [422, { error: 'identity_conflict' }, { kind: 'unknown', httpStatus: 422 }],
    ...[0, -1, 1.5, '1', 3, 4, Number.MAX_SAFE_INTEGER + 1, undefined].map(version =>
      [503, { error: 'opportunity_version_gap', expected_opportunity_version: version }, { kind: 'unknown', httpStatus: 503 }]),
    ...[{}, { status: 'applied' }, { result: 'other' }, { result: 'applied', event_id: 'another' },
      { result: 'applied', error: 'event_conflict' }, { result: 'applied', ownership_version: 2 }].map(payload =>
      [200, payload, { kind: 'unknown', httpStatus: 200 }]),
  ]) {
    const h = harness(reply(status, payload));
    assert.deepEqual(await sendLifecycleEvent(env, eventBody, h.deps), outcome, JSON.stringify([status, payload]));
    assert.equal(h.calls.length, 1);
  }
});

test('S4/S5: transport failures and response-body read failures do not cause a second attempt', async () => {
  for (const [getResponse, outcome] of [
    [() => { throw new DOMException('synthetic timeout', 'TimeoutError'); }, { kind: 'transient', httpStatus: null }],
    [() => new Response(new ReadableStream({ start(controller) { controller.error(new Error('synthetic stream error')); } }), { status: 503 }),
      { kind: 'unknown', httpStatus: 503 }],
  ]) {
    for (const send of [checkOpportunityReopen, sendLifecycleEvent]) {
      const h = harness(getResponse);
      assert.deepEqual(await send(env, send === checkOpportunityReopen ? ids : eventBody, h.deps), outcome);
      assert.equal(h.calls.length, 1);
    }
  }
});
