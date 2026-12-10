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
  'contact_inbox', 'guarded_handoff_commands', 'explicit_episode_handoffs', 'contact_unanswered', 'urgent_alerts',
  'held_chat_reminders'];

// December in Chile is UTC-3: 12:00Z is 09:00 local. 2026-12-10 is a Thursday.
test('a seller-held chat still unanswered after 2 business hours gets a second urgent alert (S3)', async t => {
  const scratch = mkdtempSync(join(tmpdir(), 'w-'));
  const data = join(scratch, 'data');
  const opts = { env: { PATH: process.env.PATH, HOME: scratch, LC_ALL: 'C' }, encoding: 'utf8', timeout: 15000 };
  const host = ['-h', scratch, '-p', '5432', '-U', 'postgres', '-d', 'postgres'];
  const args = ['-XqAt', ...host, '-v', 'ON_ERROR_STOP=1', '-v', 'VERBOSITY=terse'];
  const sql = statement => execFileSync('psql', [...args, '-c', statement], opts).trim();
  let n = 0;
  const message = (conversation, direction, at) => sql(`INSERT INTO whatsapp_messages (external_message_id,conversation_id,content)
    VALUES ('m-${++n}','${conversation}',jsonb_build_object('direction','${direction}','sender','${direction === 'inbound' ? 'customer' : 'seller'}',
      'text','hola','sent_at','${at}'))`);
  const remind = now => Number(sql(`SELECT public.whatsapp_held_chat_reminders('${now}')`));
  const reminders = () => JSON.parse(sql(`SELECT coalesce(jsonb_agg(jsonb_build_object('user',usuario_id,'message',mensaje,'link',link_url,'entity',entidad_relacionada)
    ORDER BY fecha,id),'[]') FROM notificaciones WHERE tipo='whatsapp_urgente' AND entidad_relacionada LIKE 'whatsapp_contact_reminder:%'`));
  const business = (from, to) => sql(`SELECT public.whatsapp_business_time('${from}','${to}')`);
  let started = false;
  try {
    execFileSync('initdb', ['-D', data, '-U', 'postgres', '-A', 'trust', '--no-locale', '--encoding=UTF8'], opts);
    execFileSync('pg_ctl', ['-D', data, '-l', join(scratch, 'postgres.log'), '-o', `-k ${scratch} -c listen_addresses=''`, '-w', 'start'], opts);
    started = true;
    const files = readdirSync(migrations);
    execFileSync('psql', [...args, '-f', 'tests/fixtures/whatsapp-events-schema.sql', '-c',
      'ALTER TABLE public.oportunidades ADD COLUMN perdida_at timestamptz, ADD COLUMN created_at timestamptz DEFAULT now();'], opts);
    for (const name of dependencies) {
      const file = files.find(entry => entry.endsWith(`_whatsapp_${name}.sql`));
      assert.ok(file && existsSync(join(migrations, file)), `missing migration ${name}`);
      execFileSync('psql', [...args, '-f', join(migrations, file)], opts);
    }
    const seller = sql(`SELECT id FROM usuarios WHERE email='test@example.invalid'`);
    sql(`INSERT INTO whatsapp_contacts (contact_id,phone,name) VALUES ('wa-held','+56911111111','Juan Cliente'),
        ('wa-bot','+56922222222','Bot'), ('wa-clickup','+56933333333','ClickUp');
      INSERT INTO whatsapp_contact_conversations (conversation_id,contact_id) VALUES ('c-held','wa-held'), ('c-bot','wa-bot'), ('c-clickup','wa-clickup');
      INSERT INTO whatsapp_contact_ownership (contact_id,version,owner,crm_seller_id,source) VALUES
        ('wa-held',1,'human','${seller}','crm'), ('wa-bot',1,'bot',NULL,NULL), ('wa-clickup',1,'human','${seller}','clickup');`);

    await t.test('business time follows the official hours, lunch break excluded, Chile time', () => {
      assert.equal(business('2026-12-10T20:00:00Z', '2026-12-11T13:00:00Z'), '02:00:00', 'Thu 17:00 (closed) to Fri 10:00');
      assert.equal(business('2026-12-11T20:30:00Z', '2026-12-14T12:30:00Z'), '07:30:00', 'Fri 17:30 to Mon 09:30: Saturday 8-14 counts');
      assert.equal(business('2026-12-12T12:00:00Z', '2026-12-13T21:00:00Z'), '05:00:00', 'Saturday 9:00 to Sunday: only Saturday until 14:00');
      assert.equal(business('2026-12-14T15:00:00Z', '2026-12-14T18:00:00Z'), '02:00:00', 'Mon 12:00 to 15:00 skips 13:00-14:00');
      assert.equal(business('2026-12-10T22:00:00Z', '2026-12-10T21:00:00Z'), '00:00:00', 'reversed range');
    });
    await t.test('overlapping shifts on the same day are refused, so no time counts twice', () => {
      const { status, stderr } = spawnSync('psql', [...args, '-c', `INSERT INTO whatsapp_business_hours VALUES (1,'12:00','15:00')`], opts);
      assert.notEqual(status, 0); assert.match(stderr, /conflicting key value violates exclusion constraint/);
    });
    await t.test('under 2 business hours there is no second alert', () => {
      message('c-held', 'inbound', '2026-12-10T19:30:00Z');
      message('c-bot', 'inbound', '2026-12-10T19:30:00Z');
      message('c-clickup', 'inbound', '2026-12-10T19:30:00Z');
      assert.equal(remind('2026-12-10T21:00:00Z'), 0, 'Thu 16:30 to closing at 17:00 is 0.5 business hours');
      assert.equal(remind('2026-12-11T12:00:00Z'), 0, 'overnight does not count');
      assert.deepEqual(reminders(), []);
    });
    await t.test('after 2 business hours the holder gets one second alert that opens the chat', () => {
      assert.equal(remind('2026-12-11T12:30:00Z'), 1, 'Fri 08:00 to 09:30 adds 1.5: 2 business hours');
      assert.deepEqual(reminders(), [{ user: seller, link: '/conversaciones?conversacion=c-held', entity: 'whatsapp_contact_reminder:wa-held',
        message: 'Urgente: Juan Cliente lleva más de 2 horas hábiles esperando respuesta por WhatsApp.' }]);
    });
    await t.test('it is sent once per unanswered stretch, even if the alert was read', () => {
      message('c-held', 'inbound', '2026-12-11T12:40:00Z');
      assert.equal(remind('2026-12-11T18:00:00Z'), 0);
      sql(`UPDATE notificaciones SET leido=true`);
      assert.equal(remind('2026-12-11T19:00:00Z'), 0);
      assert.equal(reminders().length, 1);
    });
    await t.test('a reply starts a new stretch, which can earn its own second alert', () => {
      message('c-held', 'outbound', '2026-12-11T13:00:00Z');
      assert.equal(remind('2026-12-11T19:00:00Z'), 0, 'answered');
      message('c-held', 'inbound', '2026-12-11T14:00:00Z');
      assert.equal(remind('2026-12-11T15:30:00Z'), 0);
      assert.equal(remind('2026-12-11T16:00:00Z'), 1);
      assert.equal(reminders().length, 2);
    });
    await t.test('a released chat gets no second alert', () => {
      sql(`UPDATE whatsapp_contact_ownership SET owner='bot',crm_seller_id=NULL,source=NULL WHERE contact_id='wa-held'`);
      message('c-held', 'inbound', '2026-12-14T12:00:00Z');
      assert.equal(remind('2026-12-14T20:00:00Z'), 0);
    });
    await t.test('only the database scheduler can run it; nobody signed in reads or changes the hours', () => {
      for (const statement of [`SELECT public.whatsapp_held_chat_reminders(now())`, `SELECT * FROM public.whatsapp_business_hours`,
        `SELECT public.whatsapp_business_time(now(),now())`]) {
        for (const role of ['anon', 'authenticated']) {
          const { status, stderr } = spawnSync('psql', [...args, '-c', `BEGIN; SET LOCAL ROLE ${role}; ${statement}; COMMIT;`], opts);
          assert.notEqual(status, 0, `${role}: ${statement}`); assert.match(stderr, /permission denied/);
        }
      }
    });
  } finally {
    if (started) execFileSync('pg_ctl', ['-D', data, '-m', 'fast', 'stop'], opts);
    rmSync(scratch, { recursive: true, force: true });
  }
});
