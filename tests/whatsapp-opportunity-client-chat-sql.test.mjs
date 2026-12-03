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
  'client_contact_association', 'opportunity_client_chat'];

const CLIENT = '10000000-0000-4000-8000-00000000000a';
const OTHER = '10000000-0000-4000-8000-00000000000b';
const op = n => `20000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const AUTH = '30000000-0000-4000-8000-000000000001';

test('every opportunity of a client lists the client contacts (S2)', async t => {
  const scratch = mkdtempSync(join(tmpdir(), 'w-'));
  const data = join(scratch, 'data');
  const opts = { env: { PATH: process.env.PATH, HOME: scratch, LC_ALL: 'C' }, encoding: 'utf8', timeout: 15000 };
  const host = ['-h', scratch, '-p', '5432', '-U', 'postgres', '-d', 'postgres'];
  const args = ['-XqAt', ...host, '-v', 'ON_ERROR_STOP=1', '-v', 'VERBOSITY=terse'];
  const sql = statement => execFileSync('psql', [...args, '-c', statement], opts).trim();
  function call(id, sub = AUTH) {
    const { status, stdout, stderr } = spawnSync('psql', [...args, '-c', 'BEGIN READ ONLY;',
      '-c', `SET LOCAL ROLE authenticated; SET LOCAL request.jwt.claim.sub='${sub}';`,
      '-c', `SELECT public.whatsapp_opportunity_client_contacts('${id}');`, '-c', 'COMMIT;'], opts);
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
      INSERT INTO oportunidades (id,codigo,titulo,cliente_id,created_at) VALUES
        ('${op(1)}','OP-1','Served','${CLIENT}','2026-12-01'), ('${op(2)}','OP-2','New','${CLIENT}','2026-12-02'),
        ('${op(3)}','OP-3','Other client','${OTHER}','2026-12-02');
      INSERT INTO whatsapp_contacts (contact_id,phone) VALUES ('wa-30','+56997093038'), ('wa-other','+56911111111');
      INSERT INTO whatsapp_contact_conversations (conversation_id,contact_id) VALUES ('conv-1','wa-30');
      INSERT INTO whatsapp_lead_links (external_lead_id,conversation_id,phone,customer_id,opportunity_id,revision,bot_requirement,requirement_hash)
        VALUES ('crm-1','conv-1','+56997093038','${CLIENT}','${op(1)}',1,'{}',repeat('a',64));`);

    await t.test('an unlinked sale of the client sees the contact and which sale it serves', () => {
      const { status, stderr, result } = call(op(2));
      assert.equal(stderr, '');
      assert.equal(status, 0);
      assert.deepEqual(result, { contacts: [{ contact_id: 'wa-30', name: null, phone: '+56997093038', linked: false,
        serving: { opportunity_id: op(1), codigo: 'OP-1' } }] });
    });
    await t.test('the served sale sees itself as linked', () => {
      assert.deepEqual(call(op(1)).result.contacts.map(c => [c.contact_id, c.linked]), [['wa-30', true]]);
    });
    await t.test('a closed served sale no longer serves the chat', () => {
      sql(`UPDATE oportunidades SET perdida_at=now() WHERE id='${op(1)}'`);
      assert.equal(call(op(2)).result.contacts[0].serving, null);
      sql(`UPDATE oportunidades SET perdida_at=NULL WHERE id='${op(1)}'`);
    });
    await t.test("another client's contacts are never listed", () => {
      assert.deepEqual(call(op(3)).result, { contacts: [{ contact_id: 'wa-other', name: null, phone: '+56911111111', linked: false, serving: null }] });
      sql(`UPDATE clientes SET telefono=NULL WHERE id='${OTHER}'`);
      assert.deepEqual(call(op(3)).result, { contacts: [] });
    });
    await t.test('unknown opportunity returns null; inactive users are refused', () => {
      const unknown = call('20000000-0000-4000-8000-0000000000ff');
      assert.equal(unknown.status, 0);
      assert.equal(unknown.result, undefined, 'psql prints SQL NULL as an empty line');
      const refused = call(op(2), '30000000-0000-4000-8000-0000000000ff');
      assert.notEqual(refused.status, 0);
      assert.match(refused.stderr, /forbidden/);
    });
  } finally {
    if (started) execFileSync('pg_ctl', ['-D', data, '-m', 'fast', 'stop'], opts);
    rmSync(scratch, { recursive: true, force: true });
  }
});
