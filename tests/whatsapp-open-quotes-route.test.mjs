import './helpers/whatsapp-typescript.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { createHmac } from 'node:crypto';
import { readFileSync } from 'node:fs';
import ts from 'typescript';

registerHooks({
  resolve(specifier, context, next) {
    if (specifier === 'server-only') return { url: 'data:text/javascript,export{}', shortCircuit: true };
    return next(specifier, context);
  },
  load(url, context, next) {
    if (!url.endsWith('.ts')) return next(url, context);
    const { outputText } = ts.transpileModule(readFileSync(new URL(url), 'utf8'),
      { compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 } });
    return { format: 'module', source: outputText, shortCircuit: true };
  },
});
const url = 'https://whbqrracrxmeuyerrbdg.supabase.co';
const secret = 'synthetic-open-quotes-shared-secret';
const key = 'synthetic-service-key';
const contact_id = 'wa-prod-contact-30';
const body = { protocol_revision: '1.3', contact_id };
const quote = { quote_ref: '847bea8a-fad7-4e44-a19e-7007a106965f', label: 'Cotización COT-0042', status: 'enviada' };
const now = 1796000000;
const signed = (raw, timestamp) => `v1=${createHmac('sha256', secret).update(`${timestamp}.`).update(raw).digest('hex')}`;
function request(payload = body, { timestamp = String(now), signature, contentType = 'application/json' } = {}) {
  const raw = Buffer.isBuffer(payload) || typeof payload === 'string' ? payload : JSON.stringify(payload);
  return new Request('https://crm.test/api/integrations/whatsapp/open-quotes', {
    method: 'POST', body: raw,
    headers: { 'Content-Type': contentType, 'X-WhatsApp-Timestamp': timestamp,
      'X-WhatsApp-Signature': signature ?? signed(raw, timestamp) },
  });
}
async function check(t, req, status, result, upstream, changeConfig) {
  t.mock.method(Date, 'now', () => now * 1000);
  t.mock.method(globalThis, 'fetch', async () => Response.json(upstream));
  const env = { WHATSAPP_EVENTS_ENABLED: 'true', WHATSAPP_EVENTS_SUPABASE_URL: url,
    WHATSAPP_EVENTS_HMAC_SECRET: secret, WHATSAPP_EVENTS_SERVICE_ROLE_KEY: key };
  const originalEnv = process.env;
  process.env = env;
  t.after(() => { process.env = originalEnv; });
  if (changeConfig) process.env.WHATSAPP_EVENTS_SUPABASE_URL = 'https://other.test';
  const { POST } = await import('../app/api/integrations/whatsapp/open-quotes/route.ts');
  const response = await POST(req);
  assert.equal(response.status, status);
  assert.equal(response.headers.get('cache-control'), 'no-store');
  assert.equal(await response.text(), JSON.stringify(result));
  const calls = fetch.mock.calls;
  assert.equal(calls.length, upstream === undefined ? 0 : 1);
  if (calls.length) {
    const [endpoint, options] = calls[0].arguments;
    assert.equal(endpoint, `${url}/rest/v1/rpc/whatsapp_open_quotes`);
    assert.equal(options.method, 'POST');
    assert.equal(options.redirect, 'error');
    assert.equal(options.headers.Authorization, `Bearer ${key}`);
    assert.deepEqual(JSON.parse(options.body), { p_contact_id: contact_id });
  }
}

for (const [name, offset] of [['exact bytes and +300s', 300], ['exact bytes and -300s', -300]]) {
  test(`S1/S2/S4: ${name} produce the approved response and no extra fields`, t => check(t,
    request(` { "contact_id": "${contact_id}", "protocol_revision": "1.3" }\n`, { timestamp: String(now + offset) }),
    200, { quotes: [quote] }, { quotes: [{ ...quote, monto_total: 125, pdf_url: 'hidden' }], customer: 'hidden' }));
}
for (const [name, req] of [
  ['missing signature', () => { const req = request('not json'); req.headers.delete('X-WhatsApp-Signature'); return req; }],
  ['missing timestamp', () => { const req = request(); req.headers.delete('X-WhatsApp-Timestamp'); return req; }],
  ['invalid signature', () => request(body, { signature: 'v1=' + '0'.repeat(64) })],
  ['expired signature', () => request(body, { timestamp: String(now - 301) })],
  ['future signature', () => request(body, { timestamp: String(now + 301) })],
  ['one changed byte', () => request(`${JSON.stringify(body)} `, { signature: signed(JSON.stringify(body), now) })],
]) test(`S1/S4: ${name} is unauthorized with no lookup`, t => check(t, req(), 401, { error: 'unauthorized' }));

for (const [name, payload, options] of [
  ['invalid JSON', '{'], ['invalid UTF-8', Buffer.from([0xff])], ['non-object', 'null'],
  ['wrong revision', { ...body, protocol_revision: '1.2' }], ['missing contact', { protocol_revision: '1.3' }],
  ['invalid contact', { ...body, contact_id: '+56900000000' }], ['extra selector', { ...body, customer_id: quote.quote_ref }],
  ['wrong content type', body, { contentType: 'text/plain' }], ['oversized body', ' '.repeat(65537)],
]) test(`S4: ${name} is invalid with no lookup`, t => check(t, request(payload, options), 400, { error: 'invalid_request' }));

for (const [name, status, result] of [
  ['no open quotes', 200, { quotes: [] }], ['unlinked', 404, { error: 'customer_not_linked' }],
  ['ambiguous', 409, { error: 'ambiguous_customer' }],
]) test(`S1/S3/S4: ${name} maps to the exact HTTP response`, t => check(t, request(), status, result, result));

test('S1: a non-dev configuration never connects', t => check(t, request(), 503, { error: 'lookup_unavailable' }, undefined, true));
test('S2: malformed upstream data fails closed', t => check(t, request(), 503, { error: 'lookup_unavailable' }, { quotes: [{ ...quote, status: 'aprobada' }] }));
