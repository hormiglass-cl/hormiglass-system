import assert from 'node:assert/strict';
import test from 'node:test';
import { requestChatAutoRelease, stageEndsClientChat } from '../lib/whatsapp/auto-release.ts';

test('S4: only Finalizado and Entregado end the client chat by stage', () => {
  assert.equal(stageEndsClientChat('prod_finalizado'), true);
  assert.equal(stageEndsClientChat('rev_entregado'), true);
  for (const stage of ['nueva', 'entregada', 'prod_fabricacion', 'rev_postventa', null, undefined]) assert.equal(stageEndsClientChat(stage), false, String(stage));
});

test('S4: the request posts only the opportunity ID and never throws', async () => {
  const calls = [];
  await requestChatAutoRelease('op-1', async (url, init) => { calls.push({ url, init }); return new Response('{}'); });
  assert.deepEqual(calls.map(({ url, init }) => [url, init.method, init.body]), [['/api/integrations/whatsapp/chat/auto-release', 'POST', '{"opportunity_id":"op-1"}']]);
  await requestChatAutoRelease('op-1', async () => { throw new Error('offline'); });
});
