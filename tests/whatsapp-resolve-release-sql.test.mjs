import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';

const migrations = 'supabase/migrations';
const dependencies = ['events_receiver', 'events_v1_1', 'events_v1_2', 'lead_panel', 'chat_commands',
  'opportunity_messages', 'message_send_prepare', 'conversations_list', 'handoffs_1_2d',
  'conversation_identity', 'handoff_closure', 'contacts_1_3', 'contact_chat_commands', 'resolve_release'];
const SELLER = '10000000-0000-4000-8000-000000000001';
const AUTH = '30000000-0000-4000-8000-000000000001';

test('resolving a legacy case first returns its seller-held chat to the bot (S5)', async t => {
  const scratch = mkdtempSync(join(tmpdir(), 'w-'));
  const data = join(scratch, 'data');
  const opts = { env: { PATH: process.env.PATH, HOME: scratch, LC_ALL: 'C' }, encoding: 'utf8', timeout: 15000 };
  const host = ['-h', scratch, '-p', '5432', '-U', 'postgres', '-d', 'postgres'];
  const args = ['-XqAt', ...host, '-v', 'ON_ERROR_STOP=1', '-v', 'VERBOSITY=terse'];
  const sql = statement => execFileSync('psql', [...args, '-c', statement], opts).trim();
  function call(conversation, sub = AUTH) {
    const { status, stdout, stderr } = spawnSync('psql', [...args, '-c', 'BEGIN;',
      '-c', `SET LOCAL ROLE authenticated; SET LOCAL request.jwt.claim.sub='${sub}';`,
      '-c', `SELECT public.whatsapp_resolve_release('${conversation}');`, '-c', 'COMMIT;'], opts);
    return { status, stderr, result: stdout.trim() ? JSON.parse(stdout) : null };
  }
  const outbox = () => JSON.parse(sql(`SELECT coalesce(jsonb_agg(jsonb_build_object('type',type,'conversation',conversation_id,'contact',contact_id)
    ORDER BY created_at),'[]') FROM whatsapp_crm_outbox`));
  let started = false;
  try {
    execFileSync('initdb', ['-D', data, '-U', 'postgres', '-A', 'trust', '--no-locale', '--encoding=UTF8'], opts);
    execFileSync('pg_ctl', ['-D', data, '-l', join(scratch, 'postgres.log'), '-o', `-k ${scratch} -c listen_addresses=''`, '-w', 'start'], opts);
    started = true;
    const files = readdirSync(migrations);
    execFileSync('psql', [...args, '-f', 'tests/fixtures/whatsapp-events-schema.sql', '-c',
      `ALTER TABLE public.oportunidades ADD COLUMN perdida_at timestamptz, ADD COLUMN created_at timestamptz DEFAULT now();
       UPDATE usuarios SET auth_id='${AUTH}' WHERE id='${SELLER}';`], opts);
    for (const name of dependencies) {
      const file = files.find(entry => entry.endsWith(`_whatsapp_${name}.sql`));
      assert.ok(file && existsSync(join(migrations, file)), `missing migration ${name}`);
      execFileSync('psql', [...args, '-f', join(migrations, file)], opts);
    }
    sql(`INSERT INTO whatsapp_handoffs (external_handoff_id,conversation_id,content,kind,protocol_revision,state,routed_seller_id) VALUES
        ('h-legacy','legacy-1','{}','commercial','1.2','acknowledged','${SELLER}'),
        ('h-mapped','mapped-1','{}','commercial','1.2','acknowledged','${SELLER}');
      INSERT INTO whatsapp_ownership (conversation_id,version,owner,crm_seller_id,source) VALUES
        ('legacy-1',2,'human','${SELLER}','crm'), ('mapped-1',2,'human','${SELLER}','crm');
      INSERT INTO whatsapp_contacts (contact_id,phone) VALUES ('wa-1','+56911111111');
      INSERT INTO whatsapp_contact_conversations (conversation_id,contact_id) VALUES ('mapped-1','wa-1');
      INSERT INTO whatsapp_contact_ownership (contact_id,version,owner,crm_seller_id,source) VALUES ('wa-1',2,'human','${SELLER}','crm');`);

    await t.test('a conversation with a 1.3 contact is never released on resolve', () => {
      const { status, stderr, result } = call('mapped-1');
      assert.equal(stderr, ''); assert.equal(status, 0);
      assert.equal(result, null);
      assert.deepEqual(outbox(), []);
    });
    await t.test('a legacy conversation held from the CRM gets a release prepared by the holder', () => {
      const { status, result } = call('legacy-1');
      assert.equal(status, 0);
      const body = JSON.parse(result.body);
      assert.equal(body.type, 'chat.release');
      assert.deepEqual(body.data, { conversation_id: 'legacy-1', crm_seller_id: SELLER, ownership_version: 2 });
      assert.deepEqual(outbox(), [{ type: 'chat.release', conversation: 'legacy-1', contact: null }]);
    });
    await t.test('a legacy chat the bot holds, or from ClickUp, is left alone; refusals never block the resolve', () => {
      sql(`DELETE FROM whatsapp_crm_outbox; UPDATE whatsapp_ownership SET source='clickup' WHERE conversation_id='legacy-1'`);
      assert.equal(call('legacy-1').result, null);
      sql(`UPDATE whatsapp_ownership SET owner='bot',crm_seller_id=NULL,source=NULL WHERE conversation_id='legacy-1'`);
      assert.equal(call('legacy-1').result, null);
      assert.equal(call('unknown').result, null);
      assert.deepEqual(outbox(), []);
    });
    await t.test('inactive users are refused', () => {
      const refused = call('legacy-1', '30000000-0000-4000-8000-0000000000ff');
      assert.notEqual(refused.status, 0);
      assert.match(refused.stderr, /forbidden/);
    });
  } finally {
    if (started) execFileSync('pg_ctl', ['-D', data, '-m', 'fast', 'stop'], opts);
    rmSync(scratch, { recursive: true, force: true });
  }
});
