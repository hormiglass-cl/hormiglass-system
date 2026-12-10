import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';

const migrations = 'supabase/migrations';
const dependencies = ['events_receiver', 'events_v1_1', 'events_v1_2', 'lead_panel', 'chat_commands',
  'opportunity_messages', 'message_send_prepare', 'conversations_list', 'handoffs_1_2d',
  'conversation_identity', 'handoff_closure', 'contacts_1_3', 'contact_chat_commands', 'contact_opportunity_link', 'auto_release'];

const SELLER = '10000000-0000-4000-8000-000000000001';
const WORKER = '10000000-0000-4000-8000-000000000002';
const SELLER_AUTH = '30000000-0000-4000-8000-000000000001';
const WORKER_AUTH = '30000000-0000-4000-8000-000000000002';
const CLIENT = '20000000-0000-4000-8000-00000000000a';
const op = n => `40000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

test('a closed sale returns its client chat to the bot (S4)', async t => {
  const scratch = mkdtempSync(join(tmpdir(), 'w-'));
  const data = join(scratch, 'data');
  const opts = { env: { PATH: process.env.PATH, HOME: scratch, LC_ALL: 'C' }, encoding: 'utf8', timeout: 15000 };
  const host = ['-h', scratch, '-p', '5432', '-U', 'postgres', '-d', 'postgres'];
  const args = ['-XqAt', ...host, '-v', 'ON_ERROR_STOP=1', '-v', 'VERBOSITY=terse'];
  const sql = statement => execFileSync('psql', [...args, '-c', statement], opts).trim();
  /** Calls the RPC as `sub`, then reads who the session is in the same transaction. */
  function release(opportunity, sub = WORKER_AUTH) {
    const { status, stdout, stderr } = spawnSync('psql', [...args, '-c', 'BEGIN;',
      '-c', `SET LOCAL ROLE authenticated; SET LOCAL request.jwt.claim.sub='${sub}';`,
      '-c', `SELECT public.whatsapp_opportunity_auto_release('${opportunity}');`,
      '-c', 'SELECT public.current_usuario_id();', '-c', 'COMMIT;'], opts);
    const [result, session] = stdout.trim().split('\n');
    return { status, stderr, result: result ? JSON.parse(result) : undefined, session };
  }
  const outbox = () => JSON.parse(sql(`SELECT coalesce(jsonb_agg(jsonb_build_object('type',type,'contact',contact_id,'actor',actor_id,
    'seller',crm_seller_id,'status',status) ORDER BY created_at),'[]') FROM whatsapp_crm_outbox`));
  let started = false;
  try {
    execFileSync('initdb', ['-D', data, '-U', 'postgres', '-A', 'trust', '--no-locale', '--encoding=UTF8'], opts);
    execFileSync('pg_ctl', ['-D', data, '-l', join(scratch, 'postgres.log'), '-o', `-k ${scratch} -c listen_addresses=''`, '-w', 'start'], opts);
    started = true;
    const files = readdirSync(migrations);
    execFileSync('psql', [...args, '-f', 'tests/fixtures/whatsapp-events-schema.sql', '-c',
      `ALTER TABLE public.oportunidades ADD COLUMN perdida_at timestamptz, ADD COLUMN created_at timestamptz DEFAULT now();
       UPDATE usuarios SET auth_id='${SELLER_AUTH}' WHERE id='${SELLER}'; UPDATE usuarios SET auth_id='${WORKER_AUTH}' WHERE id='${WORKER}';`], opts);
    for (const name of dependencies) {
      const file = files.find(entry => entry.endsWith(`_whatsapp_${name}.sql`));
      assert.ok(file && existsSync(join(migrations, file)), `missing migration ${name}`);
      execFileSync('psql', [...args, '-f', join(migrations, file)], opts);
    }
    sql(`INSERT INTO clientes (id,nombre,rut,telefono) VALUES ('${CLIENT}','Juan','A','+56911111111');
      INSERT INTO oportunidades (id,codigo,titulo,cliente_id,estado_pipeline) VALUES
        ('${op(1)}','OP-1','Obra uno','${CLIENT}','nueva'), ('${op(2)}','OP-2','Obra dos','${CLIENT}','prod_fabricacion');
      INSERT INTO whatsapp_contacts (contact_id,phone,customer_id) VALUES ('wa-1','+56911111111','${CLIENT}');
      INSERT INTO whatsapp_contact_ownership (contact_id,version,owner,crm_seller_id,source) VALUES ('wa-1',4,'human','${SELLER}','crm');`);

    await t.test('an open sale does not release the chat', () => {
      const { status, stderr, result } = release(op(1));
      assert.equal(stderr, ''); assert.equal(status, 0);
      assert.deepEqual(result, []);
      assert.deepEqual(outbox(), []);
    });
    await t.test('a lost sale keeps the chat while the client has another active sale', () => {
      sql(`UPDATE oportunidades SET perdida_at=now() WHERE id='${op(1)}'`);
      assert.deepEqual(release(op(1)).result, []);
      assert.deepEqual(outbox(), []);
    });
    await t.test('a finished sale releases as the holder when no other sale is active, and the caller stays themselves', () => {
      sql(`UPDATE oportunidades SET estado_pipeline='prod_finalizado' WHERE id='${op(2)}'`);
      const { status, stderr, result, session } = release(op(2));
      assert.equal(stderr, ''); assert.equal(status, 0);
      assert.equal(result.length, 1);
      const [command] = result;
      assert.equal(command.contact_keyed, true);
      const body = JSON.parse(command.body);
      assert.equal(body.type, 'chat.release');
      assert.deepEqual(body.data, { contact_id: 'wa-1', crm_seller_id: SELLER, ownership_version: 4 });
      assert.deepEqual(outbox(), [{ type: 'chat.release', contact: 'wa-1', actor: SELLER, seller: SELLER, status: 'sending' }]);
      assert.equal(session, WORKER, 'the caller session is restored');
    });
    await t.test('a lost sale releases once nothing else is active; delivered also counts as finished', () => {
      sql(`DELETE FROM whatsapp_crm_outbox; UPDATE oportunidades SET estado_pipeline='rev_entregado' WHERE id='${op(2)}'`);
      assert.equal(release(op(1)).result.length, 1);
      sql('DELETE FROM whatsapp_crm_outbox');
      assert.equal(release(op(2)).result.length, 1);
    });
    await t.test('a chat held by the bot or from ClickUp is never released', () => {
      sql(`DELETE FROM whatsapp_crm_outbox; UPDATE whatsapp_contact_ownership SET source='clickup'`);
      assert.deepEqual(release(op(2)).result, []);
      sql(`UPDATE whatsapp_contact_ownership SET owner='bot',crm_seller_id=NULL,source=NULL`);
      assert.deepEqual(release(op(2)).result, []);
      assert.deepEqual(outbox(), []);
    });
    await t.test('an inactive holder leaves the chat held instead of failing the caller', () => {
      sql(`UPDATE whatsapp_contact_ownership SET owner='human',crm_seller_id='${SELLER}',source='crm';
        UPDATE usuarios SET activo=false WHERE id='${SELLER}'`);
      const { status, result } = release(op(2));
      assert.equal(status, 0);
      assert.deepEqual(result, []);
      assert.deepEqual(outbox(), []);
      sql(`UPDATE usuarios SET activo=true WHERE id='${SELLER}'`);
    });
    await t.test('an unknown sale returns nothing; inactive callers are refused', () => {
      assert.deepEqual(release(op(9)).result, []);
      const refused = release(op(2), '30000000-0000-4000-8000-0000000000ff');
      assert.notEqual(refused.status, 0);
      assert.match(refused.stderr, /forbidden/);
    });
    await t.test('only signed-in users can call it; the helpers are internal', () => {
      for (const role of ['anon', 'service_role']) {
        const { status, stderr } = spawnSync('psql', [...args, '-c', `BEGIN; SET LOCAL ROLE ${role}; SELECT public.whatsapp_opportunity_auto_release('${op(2)}'); COMMIT;`], opts);
        assert.notEqual(status, 0, role); assert.match(stderr, /permission denied/, role);
      }
      const { status, stderr } = spawnSync('psql', [...args, '-c', `BEGIN; SET LOCAL ROLE authenticated; SELECT public.whatsapp_sale_ends_chat(NULL,'nueva'); COMMIT;`], opts);
      assert.notEqual(status, 0); assert.match(stderr, /permission denied/);
    });
    await t.test('it acts as the holder when the session identity lives only in request.jwt.claims (verifier P1)', () => {
      // Supabase reads the caller from request.jwt.claims; request.jwt.claim.sub may be absent.
      sql(`DELETE FROM whatsapp_crm_outbox;
        CREATE OR REPLACE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$
          SELECT (nullif(current_setting('request.jwt.claims',true),'')::jsonb->>'sub')::uuid $$;`);
      const { status, stdout, stderr } = spawnSync('psql', [...args, '-c', 'BEGIN;',
        '-c', `SET LOCAL ROLE authenticated; SET LOCAL request.jwt.claims='{"sub":"${WORKER_AUTH}","role":"authenticated"}';`,
        '-c', `SELECT jsonb_array_length(public.whatsapp_opportunity_auto_release('${op(2)}'));`,
        '-c', 'SELECT public.current_usuario_id();', '-c', 'COMMIT;'], opts);
      assert.equal(stderr, ''); assert.equal(status, 0);
      assert.deepEqual(stdout.trim().split('\n'), ['1', WORKER], 'released as the holder; the caller is restored');
      assert.deepEqual(outbox(), [{ type: 'chat.release', contact: 'wa-1', actor: SELLER, seller: SELLER, status: 'sending' }]);
    });
  } finally {
    if (started) execFileSync('pg_ctl', ['-D', data, '-m', 'fast', 'stop'], opts);
    rmSync(scratch, { recursive: true, force: true });
  }
});
