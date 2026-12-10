import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';

const migrations = 'supabase/migrations';
const dependencies = ['events_receiver', 'events_v1_1', 'events_v1_2', 'lead_panel', 'chat_commands',
  'opportunity_messages', 'message_send_prepare', 'conversations_list', 'handoffs_1_2d',
  'conversation_identity', 'handoff_closure', 'contacts_1_3', 'contact_chat_commands', 'contact_opportunity_link',
  'contact_inbox', 'guarded_handoff_commands', 'explicit_episode_handoffs', 'contact_unanswered', 'urgent_alerts'];

test('a customer message in a CRM-held chat alerts the holder as urgent (S2)', async t => {
  const scratch = mkdtempSync(join(tmpdir(), 'w-'));
  const data = join(scratch, 'data');
  const opts = { env: { PATH: process.env.PATH, HOME: scratch, LC_ALL: 'C' }, encoding: 'utf8', timeout: 15000 };
  const host = ['-h', scratch, '-p', '5432', '-U', 'postgres', '-d', 'postgres'];
  const args = ['-XqAt', ...host, '-v', 'ON_ERROR_STOP=1', '-v', 'VERBOSITY=terse'];
  const sql = statement => execFileSync('psql', [...args, '-c', statement], opts).trim();
  let n = 0;
  const message = (conversation, direction, extra = '') => sql(`INSERT INTO whatsapp_messages (external_message_id,conversation_id,content${extra ? ',historical' : ''})
    VALUES ('m-${++n}','${conversation}',jsonb_build_object('direction','${direction}','sender','${direction === 'inbound' ? 'customer' : 'seller'}',
      'text','hola','sent_at','2026-12-10T12:${String(n).padStart(2, '0')}:00Z')${extra ? `,${extra}` : ''})`);
  const alerts = () => JSON.parse(sql(`SELECT coalesce(jsonb_agg(jsonb_build_object('user',usuario_id,'message',mensaje,'link',link_url,'entity',entidad_relacionada)
    ORDER BY fecha,id),'[]') FROM notificaciones WHERE tipo='whatsapp_urgente'`));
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

    await t.test('the holder gets one urgent alert that opens the chat', () => {
      message('c-held', 'inbound');
      assert.deepEqual(alerts(), [{ user: seller, message: 'Urgente: Juan Cliente escribió por WhatsApp y espera respuesta.',
        link: '/conversaciones?conversacion=c-held', entity: 'whatsapp_contact:wa-held' }]);
    });
    await t.test('more messages while the alert is unread do not repeat it', () => {
      message('c-held', 'inbound');
      message('c-held', 'inbound');
      assert.equal(alerts().length, 1);
    });
    await t.test('once read, a new customer message alerts again', () => {
      sql(`UPDATE notificaciones SET leido=true WHERE tipo='whatsapp_urgente'`);
      message('c-held', 'inbound');
      assert.equal(alerts().length, 2);
    });
    await t.test('replies, bot chats, ClickUp chats and history imports never alert', () => {
      sql(`UPDATE notificaciones SET leido=true WHERE tipo='whatsapp_urgente'`);
      message('c-held', 'outbound');
      message('c-bot', 'inbound');
      message('c-clickup', 'inbound');
      message('c-held', 'inbound', 'true');
      assert.equal(alerts().length, 2);
    });
    await t.test('a failing alert never blocks storing the message', () => {
      sql(`ALTER TABLE notificaciones ADD CONSTRAINT no_alerts CHECK (tipo<>'whatsapp_urgente') NOT VALID`);
      message('c-held', 'inbound');
      assert.equal(sql(`SELECT count(*) FROM whatsapp_messages WHERE external_message_id='m-${n}'`), '1');
      assert.equal(alerts().length, 2);
    });
  } finally {
    if (started) execFileSync('pg_ctl', ['-D', data, '-m', 'fast', 'stop'], opts);
    rmSync(scratch, { recursive: true, force: true });
  }
});
