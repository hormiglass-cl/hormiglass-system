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
  'auto_release', 'resolve_release', 'release_reason'];

const SELLER = '10000000-0000-4000-8000-000000000001';
const ADMIN = '10000000-0000-4000-8000-00000000000a';
const SELLER_AUTH = '30000000-0000-4000-8000-000000000001';
const ADMIN_AUTH = '30000000-0000-4000-8000-00000000000a';
const CLIENT = '20000000-0000-4000-8000-00000000000a';
const op = n => `40000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

test('chat.release tells the bot why the chat is returned', async t => {
  const scratch = mkdtempSync(join(tmpdir(), 'w-'));
  const data = join(scratch, 'data');
  const opts = { env: { PATH: process.env.PATH, HOME: scratch, LC_ALL: 'C' }, encoding: 'utf8', timeout: 15000 };
  const host = ['-h', scratch, '-p', '5432', '-U', 'postgres', '-d', 'postgres'];
  const args = ['-XqAt', ...host, '-v', 'ON_ERROR_STOP=1', '-v', 'VERBOSITY=terse'];
  const sql = statement => execFileSync('psql', [...args, '-c', statement], opts).trim();
  /** Runs `statements` as the signed-in user `sub`; returns each result line. */
  function as(sub, ...statements) {
    const { status, stdout, stderr } = spawnSync('psql', [...args, '-c', 'BEGIN;',
      '-c', `SET LOCAL ROLE authenticated; SET LOCAL request.jwt.claim.sub='${sub}';`,
      ...statements.flatMap(s => ['-c', s]), '-c', 'COMMIT;'], opts);
    assert.equal(stderr, ''); assert.equal(status, 0);
    return stdout.trim().split('\n');
  }
  // Commands prepared by the contact path are internal; the CRM routes reach them as the user.
  const prepare = (sub, type) => JSON.parse(sql(`SET request.jwt.claim.sub='${sub}';
    SELECT public.whatsapp_contact_chat_prepare('wa-1','${type}',NULL,NULL)`).split('\n').pop());
  const data_ = command => JSON.parse(command.body).data;
  const reset = (owner = `'human','${SELLER}','crm'`) => sql(`DELETE FROM whatsapp_crm_outbox;
    UPDATE whatsapp_contact_ownership SET (owner,crm_seller_id,source)=(${owner}) WHERE contact_id='wa-1'`);
  let started = false;
  try {
    execFileSync('initdb', ['-D', data, '-U', 'postgres', '-A', 'trust', '--no-locale', '--encoding=UTF8'], opts);
    execFileSync('pg_ctl', ['-D', data, '-l', join(scratch, 'postgres.log'), '-o', `-k ${scratch} -c listen_addresses=''`, '-w', 'start'], opts);
    started = true;
    const files = readdirSync(migrations);
    execFileSync('psql', [...args, '-f', 'tests/fixtures/whatsapp-events-schema.sql', '-c',
      `ALTER TABLE public.oportunidades ADD COLUMN perdida_at timestamptz, ADD COLUMN created_at timestamptz DEFAULT now();
       UPDATE usuarios SET auth_id='${SELLER_AUTH}' WHERE id='${SELLER}';
       INSERT INTO usuarios (id,nombre,email,rol,auth_id) VALUES ('${ADMIN}','Admin','admin@example.invalid','admin','${ADMIN_AUTH}');`], opts);
    for (const name of dependencies) {
      const file = files.find(entry => entry.endsWith(`_whatsapp_${name}.sql`));
      assert.ok(file && existsSync(join(migrations, file)), `missing migration ${name}`);
      execFileSync('psql', [...args, '-f', join(migrations, file)], opts);
    }
    sql(`INSERT INTO clientes (id,nombre,rut,telefono) VALUES ('${CLIENT}','Juan','A','+56911111111');
      INSERT INTO oportunidades (id,codigo,titulo,cliente_id,estado_pipeline) VALUES ('${op(1)}','OP-1','Obra uno','${CLIENT}','nueva');
      INSERT INTO whatsapp_contacts (contact_id,phone,customer_id) VALUES ('wa-1','+56911111111','${CLIENT}');
      INSERT INTO whatsapp_contact_ownership (contact_id,version,owner,crm_seller_id,source) VALUES ('wa-1',4,'human','${SELLER}','crm');`);

    await t.test('the holder releasing sends seller_released', () => {
      assert.deepEqual(data_(prepare(SELLER_AUTH, 'chat.release')),
        { contact_id: 'wa-1', crm_seller_id: SELLER, ownership_version: 4, reason: 'seller_released' });
    });
    await t.test('an admin releasing someone else\'s chat sends admin_released', () => {
      reset();
      assert.equal(data_(prepare(ADMIN_AUTH, 'chat.release')).reason, 'admin_released');
    });
    await t.test('chat.take never carries a reason', () => {
      reset(`'bot',NULL,NULL`);
      assert.deepEqual(Object.keys(data_(prepare(SELLER_AUTH, 'chat.take'))), ['contact_id', 'crm_seller_id', 'ownership_version']);
    });
    await t.test('a lost sale sends opportunity_lost, and the reason does not leak into later commands', () => {
      reset();
      sql(`UPDATE oportunidades SET perdida_at=now() WHERE id='${op(1)}'`);
      const [released, leftover] = as(SELLER_AUTH, `SELECT public.whatsapp_opportunity_auto_release('${op(1)}');`,
        `SELECT '['||coalesce(current_setting('whatsapp.release_reason',true),'')||']';`);
      assert.equal(data_(JSON.parse(released)[0]).reason, 'opportunity_lost');
      assert.equal(leftover, '[]', 'cleared after the auto release');
    });
    await t.test('a finished sale sends opportunity_finished', () => {
      reset();
      sql(`UPDATE oportunidades SET perdida_at=NULL,estado_pipeline='rev_entregado' WHERE id='${op(1)}'`);
      const [released] = as(SELLER_AUTH, `SELECT public.whatsapp_opportunity_auto_release('${op(1)}');`);
      assert.equal(data_(JSON.parse(released)[0]).reason, 'opportunity_finished');
    });
    await t.test('a legacy conversation released before its case is resolved sends seller_released', () => {
      sql(`INSERT INTO whatsapp_handoffs (external_handoff_id,conversation_id,content,kind,protocol_revision,state,routed_seller_id)
          VALUES ('h-legacy','legacy-1','{}','commercial','1.2','acknowledged','${SELLER}');
        INSERT INTO whatsapp_ownership (conversation_id,version,owner,crm_seller_id,source) VALUES ('legacy-1',2,'human','${SELLER}','crm');`);
      const [released] = as(SELLER_AUTH, `SELECT public.whatsapp_resolve_release('legacy-1');`);
      assert.deepEqual(data_(JSON.parse(released)),
        { conversation_id: 'legacy-1', crm_seller_id: SELLER, ownership_version: 2, reason: 'seller_released' });
    });
    await t.test('the opportunity-keyed legacy command uses the same rule', () => {
      assert.match(sql(`SELECT pg_get_functiondef('public.whatsapp_chat_command(uuid,text)'::regprocedure)`), /whatsapp_release_reason\(seller,actor\)/);
    });
    await t.test('an unknown reason is never sent; the reason helper is internal', () => {
      assert.equal(sql(`SELECT set_config('whatsapp.release_reason','bogus',false), public.whatsapp_release_reason('${SELLER}','${ADMIN}')`), 'bogus|admin_released');
      const { status, stderr } = spawnSync('psql', [...args, '-c', `BEGIN; SET LOCAL ROLE authenticated; SELECT public.whatsapp_release_reason(NULL,NULL); COMMIT;`], opts);
      assert.notEqual(status, 0); assert.match(stderr, /permission denied/);
    });
  } finally {
    if (started) execFileSync('pg_ctl', ['-D', data, '-m', 'fast', 'stop'], opts);
    rmSync(scratch, { recursive: true, force: true });
  }
});
