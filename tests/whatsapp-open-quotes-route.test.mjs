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
async function check(t, req, status, result, upstream, changeConfig, customerMode = false) {
  t.mock.method(Date, 'now', () => now * 1000);
  t.mock.method(globalThis, 'fetch', async () => Response.json(upstream ?? { quotes: [quote] }));
  const env = { WHATSAPP_EVENTS_ENABLED: 'true', WHATSAPP_EVENTS_SUPABASE_URL: url,
    WHATSAPP_EVENTS_HMAC_SECRET: secret, WHATSAPP_EVENTS_SERVICE_ROLE_KEY: key };
  const originalEnv = process.env;
  process.env = env;
  t.after(() => { process.env = originalEnv; });
  if (changeConfig) process.env.WHATSAPP_EVENTS_SUPABASE_URL = 'https://other.test';
  const { POST } = await import('../app/api/integrations/whatsapp/open-quotes/route.ts');
  const response = await POST(req);
  const text = await response.text();
  const calls = fetch.mock.calls;
  assert.deepEqual({ status: response.status, text, lookups: calls.length },
    { status, text: JSON.stringify(result), lookups: upstream === undefined ? 0 : 1 });
  assert.equal(response.headers.get('cache-control'), 'no-store');
  if (calls.length) {
    const [endpoint, options] = calls[0].arguments;
    assert.equal(endpoint, `${url}/rest/v1/rpc/whatsapp_open_quotes${customerMode ? '_customer_v1' : ''}`);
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
const customerBody = { ...body, label_format: 'customer_v1' };
const customerQuote = { ...quote, label: 'Pastelones para retiro' };
test('customer_v1: signed opt-in selects only the descriptive RPC and permits a null label', t => {
  const fallback = { ...quote, quote_ref: '30000000-0000-4000-8000-000000000001', label: null };
  return check(t, request(customerBody), 200, { quotes: [customerQuote, fallback] },
    { quotes: [{ ...customerQuote, observations: 'internal' }, fallback] }, false, true);
});
test('customer_v1: the signature covers the format selector', t => check(t,
  request(customerBody, { signature: signed(JSON.stringify(body), now) }), 401, { error: 'unauthorized' }));
for (const payload of [
  { ...body, label_format: 'customer_v2' }, { ...body, label_format: null },
  String.raw`{"protocol_revision":"1.3","contact_id":"wa-prod-contact-30","label_format":"customer_v1","label_\u0066ormat":"customer_v1"}`,
  String.raw`{"protocol_revision":"1.3","contact_id":"unused","contact_\u0069d":"wa-prod-contact-30"}`,
]) test('customer_v1: unsupported format or duplicate members cause no lookup', t => check(t,
  request(payload), 400, { error: 'invalid_request' }));
for (const label of ['Cotización COT-0042', `Cotización ${quote.quote_ref}`, 'Nota $999', 'Pastelones\n']) {
  test(`customer_v1: unapproved label format is not returned (${JSON.stringify(label)})`, t => check(t,
    request(customerBody), 503, { error: 'lookup_unavailable' }, { quotes: [{ ...quote, label }] }, false, true));
}
for (const [error, status] of [['ambiguous_customer', 409], ['customer_not_linked', 404]]) {
  test(`customer_v1: ${error} does not expose quotes`, t => check(t, request(customerBody), status,
    { error }, { error, quotes: [customerQuote] }, false, true));
}
const repeatedSelector = '{"protocol_revision":"1.3","contact_id":"unused-test-id","contact_id":"wa-prod-contact-30"}';
for (const [name, req] of [
  ['missing signature', () => { const req = request('not json'); req.headers.delete('X-WhatsApp-Signature'); return req; }],
  ['missing timestamp', () => { const req = request(); req.headers.delete('X-WhatsApp-Timestamp'); return req; }],
  ['invalid signature', () => request(body, { signature: 'v1=' + '0'.repeat(64) })],
  ['expired signature', () => request(body, { timestamp: String(now - 301) })],
  ['future signature', () => request(body, { timestamp: String(now + 301) })],
  ['one changed byte', () => request(`${JSON.stringify(body)} `, { signature: signed(JSON.stringify(body), now) })],
  ['duplicate selector with invalid signature', () => request(repeatedSelector, { signature: 'v1=' + '0'.repeat(64) })],
]) test(`S1/S4: ${name} is unauthorized with no lookup`, t => check(t, req(), 401, { error: 'unauthorized' }));

for (const [name, payload, options] of [
  ['invalid JSON', '{'], ['invalid UTF-8', Buffer.from([0xff])], ['non-object', 'null'],
  ['wrong revision', { ...body, protocol_revision: '1.2' }], ['missing contact', { protocol_revision: '1.3' }],
  ['invalid contact', { ...body, contact_id: '+56900000000' }], ['extra selector', { ...body, customer_id: quote.quote_ref }],
  ['wrong content type', body, { contentType: 'text/plain' }], ['oversized body', ' '.repeat(65537)],
  ['duplicate selector', repeatedSelector],
  ['escaped-equivalent duplicate selector', String.raw`{"contact_id":"unused-test-id","protocol_revision":"1.3","contact_\u0069d":"wa-prod-contact-30"}`],
  ['escaped-equivalent duplicate revision', String.raw`{"protocol_revision":"1.2","protocol_\u0072evision":"1.3","contact_id":"wa-prod-contact-30"}`],
]) test(`S4: ${name} is invalid with no lookup`, t => check(t, request(payload, options), 400, { error: 'invalid_request' }));

for (const [name, status, result] of [
  ['no open quotes', 200, { quotes: [] }], ['unlinked', 404, { error: 'customer_not_linked' }],
  ['ambiguous', 409, { error: 'ambiguous_customer' }],
]) test(`S1/S3/S4: ${name} maps to the exact HTTP response`, t => check(t, request(), status, result, result));

test('S1: a non-dev configuration never connects', t => check(t, request(), 503, { error: 'lookup_unavailable' }, undefined, true));
test('S2: malformed upstream data fails closed', t => check(t, request(), 503, { error: 'lookup_unavailable' }, { quotes: [{ ...quote, status: 'aprobada' }] }));
for (const [name, label] of [
  ['free text', 'Cotización COT-0042 / presupuesto $999 / quote.pdf'],
  ['another quote’s UUID', 'Cotización 30000000-0000-4000-8000-000000000001'],
  ['overlong short code', 'Cotización COT-00042'],
  ['overlong version', 'Cotización COT-2026-1234-v12345678901'],
  ['trailing newline', 'Cotización COT-0042\n'],
]) test(`S2: ${name} from upstream is never echoed`, t => check(t, request(), 503,
  { error: 'lookup_unavailable' }, { quotes: [quote, { ...quote, label }] }));

test('S2/S4: escaped string members, versioned codes and own-reference fallback remain valid', t => {
  const quotes = [
    { ...quote, label: `Cotización ${quote.quote_ref}` },
    { ...quote, quote_ref: '30000000-0000-4000-8000-000000000001', label: 'Cotización COT-2026-123-v1' },
    { ...quote, quote_ref: '30000000-0000-4000-8000-000000000002', label: 'Cotización COT-2026-1234-v2147483647' },
  ];
  return check(t, request(String.raw`{"protocol_\u0072evision":"1\u002e3","contact_id":"wa-prod-contact-\u00330"}`),
    200, { quotes }, { quotes });
});
