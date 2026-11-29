import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { evaluate } from './whatsapp-events-proxy.test.mjs';

const source = readFileSync('proxy.ts', 'utf8');
const prefix = '/api/integrations/whatsapp/';
const next = { kind: 'next', cookies: {} };

test('S1: exact open-quotes path reaches HMAC without cookie reads or auth lookups', async () => {
  for (const cookie of [true, false]) {
    assert.deepEqual(await evaluate(source, `${prefix}open-quotes`, cookie),
      { result: next, clients: 0, cookieReads: 0 });
  }
});

test('PRESERVE: events, sibling and lookalike paths retain their session policies', async () => {
  for (const cookie of [true, false]) {
    assert.deepEqual(await evaluate(source, `${prefix}events`, cookie),
      { result: next, clients: 0, cookieReads: 0 });
    for (const path of ['messages', 'open-quotes/extra', 'open-quotes-extra']) {
      assert.deepEqual(await evaluate(source, `${prefix}${path}`, cookie),
        { result: next, clients: Number(cookie), cookieReads: 1 });
    }
  }
});
