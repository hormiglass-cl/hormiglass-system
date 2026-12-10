import assert from 'node:assert/strict';
import test from 'node:test';
import { TIPO_WHATSAPP_URGENTE, esNotificacionUrgente, contarUrgentesPendientes } from '../lib/notificaciones-urgentes.ts';

test('a WhatsApp urgent alert is urgent only while unread', () => {
  assert.equal(TIPO_WHATSAPP_URGENTE, 'whatsapp_urgente');
  assert.equal(esNotificacionUrgente({ tipo: 'whatsapp_urgente', leido: false }), true);
  assert.equal(esNotificacionUrgente({ tipo: 'whatsapp_urgente', leido: true }), false);
  assert.equal(esNotificacionUrgente({ tipo: 'sistema', leido: false }), false);
  assert.equal(esNotificacionUrgente({ tipo: null, leido: false }), false);
});

test('pending urgent alerts are counted', () => {
  assert.equal(contarUrgentesPendientes([
    { tipo: 'whatsapp_urgente', leido: false }, { tipo: 'whatsapp_urgente', leido: true },
    { tipo: 'mencion', leido: false }, { tipo: 'whatsapp_urgente', leido: false },
  ]), 2);
  assert.equal(contarUrgentesPendientes([]), 0);
});
