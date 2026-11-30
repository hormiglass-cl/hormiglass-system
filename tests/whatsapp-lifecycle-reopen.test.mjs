import './helpers/whatsapp-typescript.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';
import { reopenLinkedOpportunity } from '../lib/integrations/whatsapp/lifecycle-reopen.ts';

const actor = '10000000-0000-4000-8000-000000000001';
const opportunity = '10000000-0000-4000-8000-000000000002';
const seller = '10000000-0000-4000-8000-000000000003';
const contact = 'wa-demo-contact-1';
const context = { contact_id: contact, crm_opportunity_id: opportunity, crm_seller_id: seller };
const stored = { opportunity_id: opportunity, opportunity_version: 2, event_id: 'crm-example' };
const unavailable = { ok: false, code: 'persistence_unavailable' };
const good = data => ({ ok: true, data });

function harness(contextResult, botResult, write = good(stored)) {
  const calls = [];
  return { calls, deps: {
    context: async (...args) => { calls.push(['context', ...args]); return contextResult; },
    precheck: async (...args) => { calls.push(['precheck', ...args]); return botResult; },
    write: async (...args) => { calls.push(['write', ...args]); return write; },
  } };
}

const apply = h => reopenLinkedOpportunity(actor, opportunity, h.deps);

test('S3/S5: only an affirmative precheck of the canonical tuple can reach the trusted transactional save', async () => {
  const h = harness(good(context), { kind: 'eligible' });
  assert.deepEqual(await apply(h), { kind: 'reopened', opportunityId: opportunity });
  assert.deepEqual(h.calls, [
    ['context', actor, opportunity],
    ['precheck', { contactId: contact, opportunityId: opportunity, sellerId: seller }],
    ['write', actor, { contactId: contact, opportunityId: opportunity, sellerId: seller }],
  ]);
});

test('S5: negative or unavailable prechecks never write; context failures never fall back to legacy', async () => {
  for (const reason of ['contact_mismatch', 'identity_conflict', 'invalid_seller', 'not_reopenable']) {
    const h = harness(good(context), { kind: 'ineligible', reason });
    assert.deepEqual(await apply(h), { kind: 'refused', code: reason });
    assert.deepEqual(h.calls.map(c => c[0]), ['context', 'precheck']);
  }
  for (const result of [{ kind: 'transient', httpStatus: null }, { kind: 'unknown', httpStatus: 200 }, { kind: 'not_sent', reason: 'invalid_config' }]) {
    const h = harness(good(context), result);
    assert.deepEqual(await apply(h), { kind: 'refused', code: 'precheck_unavailable' });
    assert.deepEqual(h.calls.map(c => c[0]), ['context', 'precheck']);
  }
  for (const result of [unavailable, good({ ...context, crm_opportunity_id: seller })]) {
    const h = harness(result, { kind: 'eligible' });
    assert.deepEqual(await apply(h), { kind: 'refused', code: 'persistence_unavailable' });
    assert.deepEqual(h.calls, [['context', actor, opportunity]]);
  }
});

test('S5/PRESERVE: the deliberate legacy branch is distinct from a failed transactional recheck', async () => {
  const legacy = harness(good(null), { kind: 'eligible' });
  assert.deepEqual(await apply(legacy), { kind: 'legacy' });
  assert.deepEqual(legacy.calls, [['context', actor, opportunity]]);
  const changed = harness(good(context), { kind: 'eligible' }, { ok: false, code: 'invalid_seller' });
  assert.deepEqual(await apply(changed), { kind: 'refused', code: 'invalid_seller' });
  assert.deepEqual(changed.calls.map(c => c[0]), ['context', 'precheck', 'write']);
});
