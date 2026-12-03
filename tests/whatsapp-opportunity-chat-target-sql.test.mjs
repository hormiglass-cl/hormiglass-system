import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';

const migrations = 'supabase/migrations';
const dependencies = ['events_receiver', 'events_v1_1', 'events_v1_2', 'lead_panel', 'chat_commands',
  'opportunity_messages', 'message_send_prepare', 'conversations_list', 'handoffs_1_2d',
  'conversation_identity', 'handoff_closure', 'contacts_1_3', 'contact_chat_commands', 'contact_opportunity_link',
  'link_existing_opportunity', 'client_contact_association', 'opportunity_client_chat', 'opportunity_chat_target'];

const CLIENT = '10000000-0000-4000-8000-00000000000a';
const OTHER = '10000000-0000-4000-8000-00000000000b';
const op = n => `20000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const AUTH = '30000000-0000-4000-8000-000000000001';
const OTHER_AUTH = '30000000-0000-4000-8000-000000000002';

test('a new sale takes over its client chat through the existing link (S3)', async t => {
  const scratch = mkdtempSync(join(tmpdir(), 'w-'));
  const data = join(scratch, 'data');
  const opts = { env: { PATH: process.env.PATH, HOME: scratch, LC_ALL: 'C' }, encoding: 'utf8', timeout: 15000 };
  const host = ['-h', scratch, '-p', '5432', '-U', 'postgres', '-d', 'postgres'];
  const args = ['-XqAt', ...host, '-v', 'ON_ERROR_STOP=1', '-v', 'VERBOSITY=terse'];
  const sql = statement => execFileSync('psql', [...args, '-c', statement], opts).trim();
  function call(id, sub = AUTH, rpc = 'whatsapp_opportunity_client_contacts') {
    const { status, stdout, stderr } = spawnSync('psql', [...args, '-c', 'BEGIN READ ONLY;',
      '-c', `SET LOCAL ROLE authenticated; SET LOCAL request.jwt.claim.sub='${sub}';`,
      '-c', `SELECT public.${rpc}('${id}');`, '-c', 'COMMIT;'], opts);
    return { status, stderr, result: stdout.trim() ? JSON.parse(stdout) : undefined };
  }
  let started = false;
  try {
    execFileSync('initdb', ['-D', data, '-U', 'postgres', '-A', 'trust', '--no-locale', '--encoding=UTF8'], opts);
    execFileSync('pg_ctl', ['-D', data, '-l', join(scratch, 'postgres.log'), '-o', `-k ${scratch} -c listen_addresses=''`, '-w', 'start'], opts);
    started = true;
    const files = readdirSync(migrations);
    execFileSync('psql', [...args, '-f', 'tests/fixtures/whatsapp-events-schema.sql', '-c',
      `ALTER TABLE public.oportunidades ADD COLUMN perdida_at timestamptz, ADD COLUMN created_at timestamptz DEFAULT now();
       UPDATE usuarios SET auth_id='${AUTH}' WHERE email='test@example.invalid';`], opts);
    for (const name of dependencies) execFileSync('psql', [...args, '-f', join(migrations, files.find(file => file.endsWith(`_whatsapp_${name}.sql`)))], opts);
    sql(`INSERT INTO clientes (id,nombre,rut,telefono) VALUES ('${CLIENT}','Juan','A','+56997093038'), ('${OTHER}','Otro','B','+56911111111');
      INSERT INTO oportunidades (id,codigo,titulo,cliente_id,created_at,asignado_a) VALUES
        ('${op(1)}','OP-1','Served','${CLIENT}','2026-12-01','10000000-0000-4000-8000-000000000001'), ('${op(2)}','OP-2','New','${CLIENT}','2026-12-02','10000000-0000-4000-8000-000000000001'),
        ('${op(3)}','OP-3','Other client','${OTHER}','2026-12-02','10000000-0000-4000-8000-000000000001');
      INSERT INTO whatsapp_contacts (contact_id,phone) VALUES ('wa-30','+56997093038'), ('wa-other','+56911111111');
      INSERT INTO whatsapp_contact_conversations (conversation_id,contact_id) VALUES ('conv-1','wa-30');
      INSERT INTO whatsapp_lead_links (external_lead_id,conversation_id,phone,customer_id,opportunity_id,revision,bot_requirement,requirement_hash)
        VALUES ('crm-1','conv-1','+56997093038','${CLIENT}','${op(1)}',1,'{}',repeat('a',64));`);

    const target = (id, sub = AUTH) => call(id, sub, 'whatsapp_opportunity_chat_target');
    const link = (id, conv) => spawnSync('psql', [...args, '-c', 'BEGIN;',
      '-c', `SET LOCAL ROLE authenticated; SET LOCAL request.jwt.claim.sub='${AUTH}';`,
      '-c', `SELECT public.whatsapp_existing_opportunity_link('wa-30','${conv}','${id}');`, '-c', 'COMMIT;'], opts);
    await t.test('no target while the chat serves another open sale', () => {
      assert.equal(target(op(2)).result, undefined);
    });
    await t.test('once the served sale is closed, the newest sale gets the newest conversation', () => {
      sql(`UPDATE oportunidades SET perdida_at=now() WHERE id='${op(1)}';
        INSERT INTO whatsapp_contact_conversations (conversation_id,contact_id,created_at) VALUES ('conv-2','wa-30',now()+interval '1 minute')`);
      assert.deepEqual(target(op(2)).result, { contact_id: 'wa-30', conversation_id: 'conv-2' });
    });
    await t.test('another seller sees no target; a contact without conversations is no target', () => {
      sql(`INSERT INTO usuarios (id,nombre,email,rol,auth_id) VALUES ('10000000-0000-4000-8000-000000000009','Other','other@example.invalid','user','${OTHER_AUTH}')`);
      assert.equal(target(op(2), OTHER_AUTH).result, undefined);
      assert.equal(target(op(3)).result, undefined);
    });
    await t.test('linking the target makes the sale linked and leaves no further target', () => {
      const { status, stderr } = link(op(2), 'conv-2');
      assert.equal(stderr, '');
      assert.equal(status, 0);
      assert.equal(target(op(2)).result, undefined);
      assert.deepEqual(call(op(2)).result.contacts.map(c => [c.contact_id, c.linked, c.serving?.codigo]), [['wa-30', true, 'OP-2']]);
      assert.equal(sql(`SELECT count(*) FROM whatsapp_crm_outbox WHERE opportunity_id='${op(2)}' AND type='contact.opportunity_linked' AND existing_opportunity_link`), '1');
    });
    await t.test('two contacts for the same client: no automatic choice', () => {
      sql(`INSERT INTO oportunidades (id,codigo,titulo,cliente_id,asignado_a) VALUES ('${op(4)}','OP-4','Other','${OTHER}','10000000-0000-4000-8000-000000000001');
        INSERT INTO whatsapp_contacts (contact_id,phone) VALUES ('wa-o1','+56955550001'), ('wa-o2','+56955550002');
        INSERT INTO whatsapp_contact_conversations (conversation_id,contact_id) VALUES ('conv-o1','wa-o1'), ('conv-o2','wa-o2');
        UPDATE whatsapp_contacts SET customer_id='${OTHER}' WHERE contact_id IN ('wa-o1','wa-o2');`);
      assert.equal(target(op(4)).result, undefined);
    });
  } finally {
    if (started) execFileSync('pg_ctl', ['-D', data, '-m', 'fast', 'stop'], opts);
    rmSync(scratch, { recursive: true, force: true });
  }
});
