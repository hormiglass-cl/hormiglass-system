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
  'client_contact_association', 'contact_client_sales'];

const CLIENT = '10000000-0000-4000-8000-00000000000a';
const OTHER = '10000000-0000-4000-8000-00000000000b';
const op = n => `20000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const AUTH = '30000000-0000-4000-8000-000000000001';

test('the inbox client card lists every sale of the contact client (S5)', async t => {
  const scratch = mkdtempSync(join(tmpdir(), 'w-'));
  const data = join(scratch, 'data');
  const opts = { env: { PATH: process.env.PATH, HOME: scratch, LC_ALL: 'C' }, encoding: 'utf8', timeout: 15000 };
  const host = ['-h', scratch, '-p', '5432', '-U', 'postgres', '-d', 'postgres'];
  const args = ['-XqAt', ...host, '-v', 'ON_ERROR_STOP=1', '-v', 'VERBOSITY=terse'];
  const sql = statement => execFileSync('psql', [...args, '-c', statement], opts).trim();
  function call(id, sub = AUTH) {
    const { status, stdout, stderr } = spawnSync('psql', [...args, '-c', 'BEGIN READ ONLY;',
      '-c', `SET LOCAL ROLE authenticated; SET LOCAL request.jwt.claim.sub='${sub}';`,
      '-c', `SELECT public.whatsapp_contact_client_opportunities('${id}');`, '-c', 'COMMIT;'], opts);
    return { status, stderr, result: stdout.trim() ? JSON.parse(stdout) : undefined };
  }
  const codes = id => call(id).result.opportunities.map(sale => [sale.code, sale.serving]);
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
    sql(`INSERT INTO clientes (id,nombre,rut,telefono) VALUES ('${CLIENT}','Juan','A','+56997093038'), ('${OTHER}','Otro','B','+56911111111');
      INSERT INTO oportunidades (id,codigo,titulo,cliente_id,estado_pipeline,created_at) VALUES
        ('${op(1)}','OP-1','Served','${CLIENT}','nueva','2026-12-01'), ('${op(2)}','OP-2','New','${CLIENT}','nueva','2026-12-03'),
        ('${op(3)}','OP-3','Won','${CLIENT}','prod_fabricacion','2026-11-01'), ('${op(4)}','OP-4','Other client','${OTHER}','nueva','2026-12-02');
      INSERT INTO whatsapp_contacts (contact_id,phone) VALUES ('wa-30','+56997093038'), ('wa-none','+56922222222');
      INSERT INTO whatsapp_contact_conversations (conversation_id,contact_id) VALUES ('conv-1','wa-30');
      INSERT INTO whatsapp_lead_links (external_lead_id,conversation_id,phone,customer_id,opportunity_id,revision,bot_requirement,requirement_hash)
        VALUES ('crm-1','conv-1','+56997093038','${CLIENT}','${op(1)}',1,'{}',repeat('a',64));`);

    await t.test('lists every sale of the client, newest first, marking the one the chat serves', () => {
      const { status, stderr, result } = call('wa-30');
      assert.equal(stderr, '');
      assert.equal(status, 0);
      assert.deepEqual(result, { customer_id: CLIENT, opportunities: [
        { opportunity_id: op(2), code: 'OP-2', title: 'New', stage: 'nueva', lost: false, serving: false },
        { opportunity_id: op(1), code: 'OP-1', title: 'Served', stage: 'nueva', lost: false, serving: true },
        { opportunity_id: op(3), code: 'OP-3', title: 'Won', stage: 'prod_fabricacion', lost: false, serving: false },
      ] });
    });
    await t.test('a lost sale stays listed but no longer serves the chat', () => {
      sql(`UPDATE oportunidades SET perdida_at=now() WHERE id='${op(1)}'`);
      assert.deepEqual(codes('wa-30'), [['OP-2', false], ['OP-1', false], ['OP-3', false]]);
      assert.equal(call('wa-30').result.opportunities[1].lost, true);
      sql(`UPDATE oportunidades SET perdida_at=NULL WHERE id='${op(1)}'`);
    });
    await t.test('a contact without a client lists no sales', () => {
      assert.deepEqual(call('wa-none').result, { customer_id: null, opportunities: [] });
    });
    await t.test('unknown contact returns null; inactive users are refused', () => {
      const unknown = call('wa-unknown');
      assert.equal(unknown.status, 0);
      assert.equal(unknown.result, undefined, 'psql prints SQL NULL as an empty line');
      const refused = call('wa-30', '30000000-0000-4000-8000-0000000000ff');
      assert.notEqual(refused.status, 0);
      assert.match(refused.stderr, /forbidden/);
    });
  } finally {
    if (started) execFileSync('pg_ctl', ['-D', data, '-m', 'fast', 'stop'], opts);
    rmSync(scratch, { recursive: true, force: true });
  }
});
