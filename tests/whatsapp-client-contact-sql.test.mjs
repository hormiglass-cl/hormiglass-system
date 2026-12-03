import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';

const migrations = 'supabase/migrations';
const dependencies = ['events_receiver', 'events_v1_1', 'events_v1_2', 'lead_panel', 'chat_commands',
  'opportunity_messages', 'message_send_prepare', 'conversations_list', 'handoffs_1_2d',
  'conversation_identity', 'handoff_closure', 'contacts_1_3', 'contact_chat_commands', 'contact_opportunity_link'];

const A = '10000000-0000-4000-8000-00000000000a';
const B = '10000000-0000-4000-8000-00000000000b';
const C = '10000000-0000-4000-8000-00000000000c';
const LEAD = '10000000-0000-4000-8000-00000000000d';

test('client ↔ WhatsApp contact association by phone (S1)', async t => {
  const scratch = mkdtempSync(join(tmpdir(), 'w-'));
  const data = join(scratch, 'data');
  const opts = { env: { PATH: process.env.PATH, HOME: scratch, LC_ALL: 'C' }, encoding: 'utf8', timeout: 15000 };
  const host = ['-h', scratch, '-p', '5432', '-U', 'postgres', '-d', 'postgres'];
  const args = ['-XqAt', ...host, '-v', 'ON_ERROR_STOP=1', '-v', 'VERBOSITY=terse'];
  const sql = statement => execFileSync('psql', [...args, '-c', statement], opts).trim();
  const contact = id => sql(`SELECT coalesce(customer_id::text,'-')||' '||coalesce(customer_source,'-') FROM whatsapp_contacts WHERE contact_id='${id}'`);
  let started = false;
  try {
    execFileSync('initdb', ['-D', data, '-U', 'postgres', '-A', 'trust', '--no-locale', '--encoding=UTF8'], opts);
    execFileSync('pg_ctl', ['-D', data, '-l', join(scratch, 'postgres.log'), '-o', `-k ${scratch} -c listen_addresses=''`, '-w', 'start'], opts);
    started = true;
    const files = readdirSync(migrations);
    const base = dependencies.map(name => join(migrations, files.find(file => file.endsWith(`_whatsapp_${name}.sql`))));
    execFileSync('psql', [...args, '-f', 'tests/fixtures/whatsapp-events-schema.sql', '-c',
      'ALTER TABLE public.oportunidades ADD COLUMN perdida_at timestamptz;'], opts);
    for (const file of base) execFileSync('psql', [...args, '-f', file], opts);
    // State before the feature: one lead-associated contact, one unassociated contact whose phone
    // matches exactly one client (backfill), one whose phone matches two clients.
    sql(`INSERT INTO clientes (id,nombre,rut,telefono) VALUES
      ('${A}','Juan','A','+56 9 9709 3038'), ('${B}','Twin 1','B','+56911111111'), ('${C}','Twin 2','C','56911111111'),
      ('${LEAD}','Lead','D','+56922222222');
      INSERT INTO whatsapp_contacts (contact_id,customer_id,phone) VALUES
      ('lead-contact','${LEAD}','+56922222222'), ('backfill',NULL,'+56997093038');`);
    sql(`INSERT INTO whatsapp_contacts (contact_id,phone) VALUES ('twins','+56911111111')`);
    execFileSync('psql', [...args, '-f', join(migrations, files.find(file => file.endsWith('_whatsapp_client_contact_association.sql')))], opts);

    await t.test('backfill associates a unique phone match and marks existing associations as lead', () => {
      assert.equal(contact('backfill'), `${A} phone`);
      assert.equal(contact('lead-contact'), `${LEAD} lead`);
    });
    await t.test('two clients with the same phone associate nothing', () => {
      assert.equal(contact('twins'), '- -');
    });
    await t.test('a new contact from the bot is associated by phone; a 9-digit Chilean mobile matches', () => {
      sql(`INSERT INTO clientes (id,nombre,rut,telefono) VALUES ('10000000-0000-4000-8000-00000000000e','Local','E','9 3333 4444')`);
      sql(`INSERT INTO whatsapp_contacts (contact_id) VALUES ('new-contact')`);
      assert.equal(contact('new-contact'), '- -');
      sql(`UPDATE whatsapp_contacts SET phone='+56933334444' WHERE contact_id='new-contact'`);
      assert.equal(contact('new-contact'), '10000000-0000-4000-8000-00000000000e phone');
    });
    await t.test('a client created with the phone of an unassociated contact claims it', () => {
      sql(`INSERT INTO whatsapp_contacts (contact_id,phone) VALUES ('waiting','+56944445555')`);
      assert.equal(contact('waiting'), '- -');
      sql(`INSERT INTO clientes (id,nombre,rut,telefono) VALUES ('10000000-0000-4000-8000-00000000000f','Nuevo','F','+56944445555')`);
      assert.equal(contact('waiting'), '10000000-0000-4000-8000-00000000000f phone');
    });
    await t.test('editing the phone moves a phone association; removing the match clears it', () => {
      sql(`UPDATE clientes SET telefono='+56955556666' WHERE id='10000000-0000-4000-8000-00000000000f'`);
      assert.equal(contact('waiting'), '- -');
      sql(`UPDATE clientes SET telefono='+56944445555' WHERE id='${C}'`);
      assert.equal(contact('waiting'), `${C} phone`);
      assert.equal(contact('twins'), `${B} phone`, 'the twin phone is now unique to B');
    });
    await t.test('a lead association is never reassigned by a client phone edit', () => {
      sql(`UPDATE clientes SET telefono='+56900000099' WHERE id='${LEAD}'`);
      sql(`UPDATE clientes SET telefono='+56922222222' WHERE id='${A}'`);
      assert.equal(contact('lead-contact'), `${LEAD} lead`);
    });
    await t.test('a sale link fixes the association to the sale customer as lead', () => {
      sql(`INSERT INTO whatsapp_contact_conversations (conversation_id,contact_id) VALUES ('conv-twins','twins');
        INSERT INTO oportunidades (id,codigo,titulo,cliente_id) VALUES ('20000000-0000-4000-8000-000000000001','OP-1','Sale','${C}');
        INSERT INTO whatsapp_lead_links (external_lead_id,conversation_id,phone,customer_id,opportunity_id,revision,bot_requirement,requirement_hash)
        VALUES ('crm-1','conv-twins','+56911111111','${C}','20000000-0000-4000-8000-000000000001',1,'{}',repeat('a',64))`);
      assert.equal(contact('twins'), `${C} lead`);
      sql(`UPDATE clientes SET telefono=NULL WHERE id='${C}'`);
      assert.equal(contact('twins'), `${C} lead`, 'a linked contact keeps its association');
    });
    await t.test('the existing receiver write (customer_id on a NULL association) is recorded as lead', () => {
      sql(`INSERT INTO whatsapp_contacts (contact_id,phone) VALUES ('receiver','+56977778888')`);
      sql(`UPDATE whatsapp_contacts SET customer_id='${B}' WHERE contact_id='receiver' AND customer_id IS NULL`);
      assert.equal(contact('receiver'), `${B} lead`);
    });
    await t.test('the trigger functions are not callable by API roles', () => {
      const grants = sql(`SELECT count(*) FROM information_schema.routine_privileges
        WHERE routine_name LIKE 'whatsapp\\_%contact%' AND grantee IN ('anon','authenticated','service_role')
        AND routine_name IN ('whatsapp_associate_contact','whatsapp_client_phone_changed','whatsapp_contact_phone_changed','whatsapp_contact_link_customer')`);
      assert.equal(grants, '0');
    });
  } finally {
    if (started) execFileSync('pg_ctl', ['-D', data, '-m', 'fast', 'stop'], opts);
    rmSync(scratch, { recursive: true, force: true });
  }
});
