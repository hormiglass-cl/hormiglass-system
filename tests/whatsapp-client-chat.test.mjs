import test from 'node:test';
import assert from 'node:assert/strict';
import { clientContactLabel, parseClientContacts, servingLabel } from '../lib/whatsapp/client-chat.ts';

const contact = { contact_id: 'wa-30', name: null, phone: '+56997093038', linked: false, serving: null };

test('parseClientContacts accepts only the RPC shape', () => {
  assert.deepEqual(parseClientContacts({ contacts: [{ ...contact, serving: { opportunity_id: 'op-1', codigo: 'OP-1' } }] }),
    [{ ...contact, serving: { opportunity_id: 'op-1', codigo: 'OP-1' } }]);
  for (const data of [null, undefined, [], [{ message_id: 'm' }], { contacts: 'x' }]) assert.deepEqual(parseClientContacts(data), []);
  assert.deepEqual(parseClientContacts({ contacts: [{ name: 'no id' }, { contact_id: 'ok', linked: 'yes', serving: { codigo: 'OP' } }] }),
    [{ contact_id: 'ok', name: null, phone: null, linked: false, serving: null }]);
});

test('servingLabel says which sale the chat serves', () => {
  assert.equal(servingLabel({ ...contact, linked: true }, 'op-2'), 'Este chat atiende esta venta.');
  assert.equal(servingLabel({ ...contact, serving: { opportunity_id: 'op-1', codigo: 'OP-1' } }, 'op-2'), 'Este chat atiende la venta OP-1.');
  assert.equal(servingLabel(contact, 'op-2'), 'Este chat no atiende ninguna venta abierta.');
});

test('clientContactLabel prefers the name, then the phone', () => {
  assert.equal(clientContactLabel({ ...contact, name: 'Juan' }), 'Juan');
  assert.equal(clientContactLabel(contact), '+56997093038');
  assert.equal(clientContactLabel({ ...contact, phone: null }), 'Contacto de WhatsApp');
});
