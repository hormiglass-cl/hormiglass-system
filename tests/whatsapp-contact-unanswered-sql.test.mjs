import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';

const migrations = 'supabase/migrations';
const dependencies = ['events_receiver', 'events_v1_1', 'events_v1_2', 'lead_panel', 'chat_commands',
  'opportunity_messages', 'message_send_prepare', 'conversations_list', 'handoffs_1_2d',
  'conversation_identity', 'handoff_closure', 'contacts_1_3', 'contact_chat_commands', 'contact_opportunity_link',
  'contact_inbox', 'guarded_handoff_commands', 'explicit_episode_handoffs', 'contact_unanswered'];
const AUTH = '30000000-0000-4000-8000-000000000001';

test('the inbox counts customer messages since the last reply (S1)', async t => {
  const scratch = mkdtempSync(join(tmpdir(), 'w-'));
  const data = join(scratch, 'data');
  const opts = { env: { PATH: process.env.PATH, HOME: scratch, LC_ALL: 'C' }, encoding: 'utf8', timeout: 15000 };
  const host = ['-h', scratch, '-p', '5432', '-U', 'postgres', '-d', 'postgres'];
  const args = ['-XqAt', ...host, '-v', 'ON_ERROR_STOP=1', '-v', 'VERBOSITY=terse'];
  const sql = statement => execFileSync('psql', [...args, '-c', statement], opts).trim();
  function inbox() {
    const { status, stdout, stderr } = spawnSync('psql', [...args, '-c', 'BEGIN READ ONLY;',
      '-c', `SET LOCAL ROLE authenticated; SET LOCAL request.jwt.claim.sub='${AUTH}';`,
      '-c', 'SELECT public.whatsapp_contact_inbox();', '-c', 'COMMIT;'], opts);
    assert.equal(stderr, '');
    assert.equal(status, 0);
    return JSON.parse(stdout);
  }
  const unanswered = id => inbox().find(row => row.contact_id === id)?.unanswered;
  let n = 0;
  const message = (conversation, direction, sender, at) => sql(`INSERT INTO whatsapp_messages (external_message_id,conversation_id,content)
    VALUES ('m-${++n}','${conversation}',jsonb_build_object('direction','${direction}','sender','${sender}','text','hola','sent_at','${at}'))`);
  let started = false;
  try {
    execFileSync('initdb', ['-D', data, '-U', 'postgres', '-A', 'trust', '--no-locale', '--encoding=UTF8'], opts);
    execFileSync('pg_ctl', ['-D', data, '-l', join(scratch, 'postgres.log'), '-o', `-k ${scratch} -c listen_addresses=''`, '-w', 'start'], opts);
    started = true;
    const files = readdirSync(migrations);
    execFileSync('psql', [...args, '-f', 'tests/fixtures/whatsapp-events-schema.sql', '-c',
      `ALTER TABLE public.oportunidades ADD COLUMN perdida_at timestamptz, ADD COLUMN created_at timestamptz DEFAULT now();
       UPDATE usuarios SET auth_id='${AUTH}' WHERE email='test@example.invalid';`], opts);
    for (const name of dependencies) {
      const file = files.find(entry => entry.endsWith(`_whatsapp_${name}.sql`));
      assert.ok(file && existsSync(join(migrations, file)), `missing migration ${name}`);
      execFileSync('psql', [...args, '-f', join(migrations, file)], opts);
    }
    sql(`INSERT INTO whatsapp_contacts (contact_id,phone) VALUES ('wa-1','+56911111111'), ('wa-2','+56922222222');
      INSERT INTO whatsapp_contact_conversations (conversation_id,contact_id) VALUES ('c-1a','wa-1'), ('c-1b','wa-1'), ('c-2','wa-2');`);

    await t.test('a contact without messages has nothing unanswered', () => {
      assert.equal(unanswered('wa-2'), 0);
    });
    await t.test('customer messages after the last reply are counted', () => {
      message('c-1a', 'outbound', 'seller', '2026-12-10T12:00:00Z');
      message('c-1a', 'inbound', 'customer', '2026-12-10T12:05:00Z');
      message('c-1a', 'inbound', 'customer', '2026-12-10T12:06:00Z');
      assert.equal(unanswered('wa-1'), 2);
    });
    await t.test('every episode of the contact counts', () => {
      message('c-1b', 'inbound', 'customer', '2026-12-10T12:07:00Z');
      assert.equal(unanswered('wa-1'), 3);
    });
    await t.test('a reply in any episode clears the count; opening the chat does not', () => {
      message('c-1b', 'outbound', 'seller', '2026-12-10T12:10:00Z');
      assert.equal(unanswered('wa-1'), 0);
      message('c-1a', 'inbound', 'customer', '2026-12-10T12:11:00Z');
      assert.equal(unanswered('wa-1'), 1);
    });
    await t.test('a customer who never got a reply counts every message', () => {
      message('c-2', 'inbound', 'customer', '2026-12-10T12:00:00Z');
      assert.equal(unanswered('wa-2'), 1);
    });
    await t.test('the inbox row keeps its existing fields', () => {
      const row = inbox().find(entry => entry.contact_id === 'wa-1');
      for (const key of ['kind', 'state', 'owner', 'holder_name', 'last_message', 'last_inbound_at', 'contexts', 'handoffs'])
        assert.ok(key in row, `missing ${key}`);
      assert.equal(row.last_message.sent_at, '2026-12-10T12:11:00Z');
    });
  } finally {
    if (started) execFileSync('pg_ctl', ['-D', data, '-m', 'fast', 'stop'], opts);
    rmSync(scratch, { recursive: true, force: true });
  }
});
