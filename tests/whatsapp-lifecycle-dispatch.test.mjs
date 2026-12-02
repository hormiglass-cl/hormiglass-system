import './helpers/whatsapp-typescript.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';
import { dispatchLifecycleHead, recoverLifecycleHead } from '../lib/integrations/whatsapp/lifecycle-dispatch.ts';

const opportunity = '10000000-0000-4000-8000-000000000001';
const actor = '10000000-0000-4000-8000-000000000002';
const seller = '10000000-0000-4000-8000-000000000003';
const token = '10000000-0000-4000-8000-000000000004';
const event = 'crm-original';
const contact = 'wa-demo-contact-1';
const body = JSON.stringify({ type: 'opportunity.reopened', event_id: event, data: {
  crm_opportunity_id: opportunity, contact_id: contact, crm_seller_id: seller, opportunity_version: 3,
}}, null, 2) + '\r\n';
const head = { event_id: event, opportunity_id: opportunity, opportunity_version: 3, type: 'opportunity.reopened',
  body, status: 'pending', link_confirmed: true };
const blocked = { ...head, status: 'blocked', http_status: 409, error_code: 'identity_conflict', blocked_attempt_id: token };
const claim = { ...head, status: 'sending', claim_token: token };

function harness(overrides = {}, decision = { kind: 'eligible' }, sent = { kind: 'accepted', disposition: 'applied' }) {
  const calls = [];
  const replies = { head, claim, result: { ...head, status: 'delivered' }, recover_prechecked: head, ...overrides };
  const rpc = async (name, input) => { calls.push([name, input]); return { ok: true, data: replies[name] }; };
  const send = async input => { calls.push(['send', input]); return sent; };
  const precheck = async identity => { calls.push(['precheck', identity]); return decision; };
  return { calls, rpc, send, precheck };
}

test('S4: dispatch sends the persisted body only after claiming the exact head and never chases the next version', async () => {
  const h = harness();
  assert.deepEqual(await dispatchLifecycleHead(h), { kind: 'settled', status: 'delivered' });
  assert.deepEqual(h.calls, [
    ['head', {}], ['claim', { p_opportunity_id: opportunity, p_expected_event_id: event }], ['send', body],
    ['result', { p_event_id: event, p_claim_token: token, p_http_status: 200, p_result: { result: 'applied' } }],
  ]);
  for (const overrides of [{ head: blocked }, { head: { ...head, link_confirmed: false } }, { claim: null }, { claim: { ...claim, body: body + ' ' } }]) {
    const skipped = harness(overrides);
    await dispatchLifecycleHead(skipped);
    assert.ok(skipped.calls.every(([name]) => name !== 'send' && name !== 'result'));
  }
});

test('S4/S6: gap metadata stays structured; an unknown 503 is not recorded as availability', async () => {
  for (const [sent, status, result] of [
    [{ kind: 'version_gap', expectedOpportunityVersion: 2 }, 503, { error: 'opportunity_version_gap', expected_opportunity_version: 2 }],
    [{ kind: 'unknown', httpStatus: 503 }, 503, { error: 'invalid_response' }],
    [{ kind: 'recoverable', reason: 'identity_conflict' }, 409, { error: 'identity_conflict' }],
    [{ kind: 'permanent', reason: 'contact_mismatch' }, 422, { error: 'contact_mismatch' }],
    [{ kind: 'permanent', reason: 'not_reopenable' }, 422, { error: 'not_reopenable' }],
  ]) {
    const h = harness({ result: { ...head, status: 'blocked' } }, undefined, sent);
    assert.deepEqual(await dispatchLifecycleHead(h), { kind: 'settled', status: 'blocked' });
    assert.deepEqual(h.calls.at(-1)[1], { p_event_id: event, p_claim_token: token, p_http_status: status, p_result: result });
    assert.equal(h.calls.filter(([name]) => name === 'send').length, 1);
  }
  const busy = harness({ result: { ...head, status: 'pending' } }, undefined, { kind: 'transient', httpStatus: 503 });
  assert.deepEqual(await dispatchLifecycleHead(busy), { kind: 'settled', status: 'pending' });
  assert.deepEqual(busy.calls.at(-1)[1], { p_event_id: event, p_claim_token: token, p_http_status: 503, p_result: null });
});

test('S6: recovery checks the immutable blocked tuple, audits the explicit reason, and does not send inline', async () => {
  const h = harness({ head: blocked });
  const input = { actor, opportunity, event, reason: 'Conflict resolved' };
  assert.deepEqual(await recoverLifecycleHead(input, h), { kind: 'pending' });
  assert.deepEqual(h.calls, [
    ['head', { p_opportunity_id: opportunity }],
    ['precheck', { contactId: contact, opportunityId: opportunity, sellerId: seller }],
    ['recover_prechecked', { p_actor_auth_id: actor, p_event_id: event, p_blocked_attempt_id: token, p_reason: 'Conflict resolved' }],
  ]);
  for (const [candidate, decision] of [
    [head, { kind: 'eligible' }],
    [{ ...blocked, error_code: 'contact_mismatch' }, { kind: 'eligible' }],
    [{ ...blocked, http_status: 422, error_code: 'not_reopenable' }, { kind: 'eligible' }],
    [blocked, { kind: 'ineligible', reason: 'invalid_seller' }],
  ]) {
    const refused = harness({ head: candidate }, decision);
    assert.equal((await recoverLifecycleHead(input, refused)).kind, 'refused');
    assert.ok(refused.calls.every(([name]) => name !== 'recover_prechecked' && name !== 'send'));
  }
});
