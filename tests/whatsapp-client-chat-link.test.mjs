import test from 'node:test';
import assert from 'node:assert/strict';
import { linkToClientChat, parseChatTarget } from '../lib/whatsapp/contact-opportunity-client.ts';

const supabaseWith = (data, error = null) => ({ rpc: async (name, args) => {
  assert.equal(name, 'whatsapp_opportunity_chat_target');
  assert.deepEqual(args, { p_opportunity_id: 'op-2' });
  return { data, error };
} });
const fetcher = (status, body, calls = []) => async (url, init) => {
  calls.push({ url, body: JSON.parse(init.body) });
  return { ok: status < 400, json: async () => body };
};

test('parseChatTarget accepts only a contact and a conversation', () => {
  assert.deepEqual(parseChatTarget({ contact_id: 'wa-30', conversation_id: 'conv-2' }), { contact_id: 'wa-30', conversation_id: 'conv-2' });
  for (const data of [null, {}, { contact_id: 'wa-30' }, { contact_id: '', conversation_id: 'c' }]) assert.equal(parseChatTarget(data), null);
});

test('no target (or an unavailable RPC) links nothing and sends nothing', async () => {
  const calls = [];
  assert.equal(await linkToClientChat(supabaseWith(null), 'op-2', fetcher(200, {}, calls)), false);
  assert.equal(await linkToClientChat(supabaseWith(null, { message: 'missing' }), 'op-2', fetcher(200, {}, calls)), false);
  assert.deepEqual(calls, []);
});

test('a target is linked through the existing-opportunity link', async () => {
  const calls = [];
  const linked = await linkToClientChat(supabaseWith({ contact_id: 'wa-30', conversation_id: 'conv-2' }), 'op-2',
    fetcher(200, { opportunity_id: 'op-2', event_id: 'crm-1' }, calls));
  assert.equal(linked, true);
  assert.deepEqual(calls, [{ url: '/api/integrations/whatsapp/contact-opportunity',
    body: { action: 'link_existing', contact_id: 'wa-30', conversation_id: 'conv-2', opportunity_id: 'op-2' } }]);
});

test('a refusal or a missing receipt surfaces a message', async () => {
  const target = supabaseWith({ contact_id: 'wa-30', conversation_id: 'conv-2' });
  await assert.rejects(linkToClientChat(target, 'op-2', fetcher(409, { error: 'opportunity_exists' })),
    { message: 'El vínculo o la oportunidad ya no está disponible. Actualiza la ficha para revisar su estado.' });
  await assert.rejects(linkToClientChat(target, 'op-2', fetcher(200, { opportunity_id: 'op-2' })),
    { message: 'No se recibió el comprobante. Actualiza la ficha antes de volver a intentar.' });
});
