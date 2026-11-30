import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, readFileSync, existsSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { execFileSync, execFile } from 'node:child_process';
import { promisify } from 'node:util';
const run = promisify(execFile);
test('S4/S5/S6/S7: service RPC transactions, grants, identities and concurrent deliveries', async t => {
  const scratch = mkdtempSync(join(tmpdir(), 'w-'));
  const data = join(scratch, 'data'); const port = '5432';
  // Unique Unix socket directory, TCP disabled. Never use ambient PG connection variables.
  const env = { PATH: process.env.PATH, HOME: scratch, LANG: 'C', LC_ALL: 'C' };
  const opts = { env, encoding: 'utf8', timeout: 15000 };
  const args = ['-X', '-h', scratch, '-p', port, '-U', 'postgres', '-d', 'postgres', '-v', 'ON_ERROR_STOP=1'];
  let started = false;
  try {
    execFileSync('initdb', ['-D', data, '-U', 'postgres', '-A', 'trust', '--no-locale', '--encoding=UTF8'], opts);
    execFileSync('pg_ctl', ['-D', data, '-l', join(scratch, 'postgres.log'), '-o', `-k ${scratch} -p ${port} -c listen_addresses=''`, '-w', 'start'], opts); started = true;
    for (const path of ['tests/fixtures/whatsapp-events-schema.sql', 'supabase/migrations/20261104120000_whatsapp_events_receiver.sql', 'supabase/migrations/20261104130000_whatsapp_events_v1_1.sql', 'supabase/tests/whatsapp_events_receiver.sql', 'supabase/migrations/20261111160000_whatsapp_events_v1_2.sql', 'supabase/tests/whatsapp_events_v1_1.sql', 'supabase/tests/whatsapp_events_v1_2.sql', 'supabase/migrations/20261111170000_whatsapp_lead_panel.sql', 'supabase/tests/whatsapp_lead_panel.sql', 'supabase/migrations/20261115120000_whatsapp_chat_commands.sql', 'supabase/tests/whatsapp_chat_commands.sql', 'supabase/migrations/20261118130000_whatsapp_opportunity_messages.sql', 'supabase/tests/whatsapp_opportunity_messages.sql', 'supabase/migrations/20261118140000_whatsapp_message_send_prepare.sql', 'supabase/tests/whatsapp_message_send_prepare.sql', 'supabase/migrations/20261124100000_whatsapp_handoffs_1_2d.sql', 'supabase/tests/whatsapp_handoffs_1_2d.sql', 'supabase/migrations/20261124110000_whatsapp_conversation_identity.sql', 'supabase/tests/whatsapp_conversation_identity.sql', 'supabase/migrations/20261124120000_whatsapp_handoff_closure.sql', 'supabase/tests/whatsapp_handoff_closure.sql', 'supabase/migrations/20261126100000_whatsapp_contacts_1_3.sql', 'supabase/tests/whatsapp_contacts_1_3.sql'])execFileSync('psql', [...args, '-f', resolve(path)], opts);
    const contactMigration = 'supabase/migrations/20261127100000_whatsapp_contact_chat_commands.sql';
    execFileSync('psql', [...args, '-f', resolve(contactMigration)], opts);
    execFileSync('psql', [...args, '-f', resolve('supabase/tests/whatsapp_contact_chat_commands.sql')], opts);
    // S3c: applied before the S3b checks below, so they also run against the amended contact RPCs.
    execFileSync('psql', [...args, '-f', resolve('supabase/migrations/20261127120000_whatsapp_contact_opportunity_link.sql')], opts);
    execFileSync('psql', [...args, '-f', resolve('supabase/tests/whatsapp_contact_opportunity_link.sql')], opts);
    const call = async (sql, role = 'authenticated', user = 2, rollback = false) => {
      const authId = typeof user === 'number' ? `73100000-0000-4000-8000-00000000000${user}` : user;
      const auth = `SET LOCAL ROLE ${role}; SET LOCAL request.jwt.claim.sub='${authId}';`;
      try {
        const query = ['-c', `${auth} ${sql}`];
        const { stdout, stderr } = await run('psql', [...args, '-v', 'VERBOSITY=terse', '-qAt',
          ...(rollback ? ['-c', 'BEGIN', ...query, '-c', 'ROLLBACK'] : query)], opts);
        return { code: 0, stdout, stderr };
      } catch ({ code, stdout, stderr }) { return { code, stdout, stderr }; }
    };
    const ok = ({ code, stdout, stderr }) => {
      assert.equal(stderr, ''); assert.equal(code, 0);
      return JSON.parse(stdout);
    };
    const reject = ({ code, stdout, stderr }, message) => {
      assert.equal(code, 1); assert.equal(stdout, '');
      assert.equal(stderr, `ERROR:  ${message}\n`);
    };
    const take = (key = 'cc-main') => `SELECT whatsapp_contact_chat_command('${key}','chat.take');`;
    const release = `SELECT whatsapp_contact_chat_command('cc-main','chat.release');`;
    const send = (id = 1, key = 'cc-main') => `SELECT whatsapp_contact_message_send_prepare('${key}','74000000-0000-4000-8000-00000000000${id}','hola');`;
    const result = (event, version, status = 200) => call(`SELECT whatsapp_chat_command_result('${event.event_id}',${status},'{"result":"applied","ownership_version":${version}}',1);`, 'service_role');
    const op = "(SELECT id FROM oportunidades WHERE titulo='Contact command fixture')";
    const opportunity = execFileSync('psql', [...args, '-qAt', '-c', `SELECT ${op}`], opts).trim();
    const byOp = `SELECT whatsapp_chat_command('${opportunity}','chat.take');`;
    const byEpisode = `SELECT whatsapp_conversation_chat_command('cc-episode-2','chat.take');`;
    const byOpSend = `SELECT whatsapp_message_send_prepare('${opportunity}','74000000-0000-4000-8000-000000000001','hola');`;
    const byEpisodeSend = `SELECT whatsapp_conversation_message_send_prepare('cc-episode-2','74000000-0000-4000-8000-000000000001','hola');`;
    await t.test('S3b: linked aliases emit only contact identity (even for unassigned sellers without a handoff)', async () => {
      const check = (prepared, type) => {
        const e = JSON.parse(prepared.body);
        assert.equal(e.protocol_revision, '1.3'); assert.equal(e.type, type);
        assert.deepEqual(Object.keys(e.data).filter(k => /^(contact_id|conversation_id|crm_opportunity_id)$/.test(k)), ['contact_id']);
        assert.equal(e.data.contact_id, 'cc-main');
        assert.equal(e.data.crm_seller_id, '73000000-0000-4000-8000-000000000002');
        return e.data.ownership_version;
      };
      const prepared = ok(await call(byOp));
      assert.equal(check(prepared, 'chat.take'), 8);
      assert.equal(ok(await result(prepared, 8)).error_code, 'invalid_response');
      const intent = ok(await call(byOpSend));
      assert.equal(check(intent, 'message.send'), 8);
      assert.deepEqual(ok(await call(byEpisodeSend)), { ...intent, reused: true });
      assert.deepEqual(ok(await call(send())), { ...intent, reused: true });
    });
    await t.test('S3b: permissions and holder conflicts do not write a command, intent or version', async () => {
      for (const sql of [take(), release, send(2)]) {
        reject(await call(sql, 'anon'), `permission denied for function ${sql.split(/[ (]/)[1]}`);
        for (const user of [4, 5, 9]) reject(await call(sql, 'authenticated', user), 'forbidden');
      }
      reject(await call(take('does-not-exist')), 'chat_not_linked');
      const taken = ok(await call(take(), 'authenticated', 1));
      assert.equal(JSON.parse(taken.body).data.ownership_version, 8);
      reject(await call(`SELECT whatsapp_chat_command_result('${taken.event_id}',200,'{}',1);`), 'permission denied for function whatsapp_chat_command_result');
      assert.equal(ok(await result(taken, 9)).ownership_version, 9);
      const byOpState = `SELECT whatsapp_chat_state('${opportunity}');`;
      const byEpisodeState = `SELECT whatsapp_conversation_chat_state('cc-episode-2');`;
      const held = ok(await call(byOpState));
      assert.deepEqual(ok(await call(byEpisodeState)), held);
      assert.equal(held.ownership_version, 9);
      assert.equal(held.owner, 'human');
      assert.equal(held.can_take, false);
      assert.equal(held.can_release, false);
      assert.equal(held.last_command.status, 'applied');
      for (const sql of [take(), release, send(2)]) reject(await call(sql), 'ownership_conflict');
      reject(await call(take(), 'authenticated', 3), 'ownership_conflict');
      reject(await call(send(2), 'authenticated', 3), 'ownership_conflict');
      assert.deepEqual(ok(await call(byOpState)), held, 'rejections leave the version and last command unchanged');
      const released = ok(await call(release, 'authenticated', 3));
      assert.equal(JSON.parse(released.body).data.crm_seller_id, '73000000-0000-4000-8000-000000000001');
      assert.equal(JSON.parse(released.body).data.ownership_version, 9);
      assert.equal(ok(await result(released, 10)).ownership_version, 10);
      const state = ok(await call(byOpState));
      assert.equal(state.can_take, true, 'unassigned seller can take released customer');
      assert.equal(state.ownership_version, 10);
      const intent = ok(await call(send(2)));
      assert.equal(intent.reused, false, 'rejections did not reserve a send intent');
      reject(await call(send(2, 'cc-other')), 'client_message_id_conflict');
      reject(await call(send(2), 'authenticated', 3), 'forbidden');
      assert.deepEqual(ok(await call(send(2))), { ...intent, reused: true });
    });
    await t.test('S3b: concurrent opportunity and conversation aliases serialize per contact, not by episode', async () => {
      const outcomes = await Promise.all([call(byOp), call(byEpisode)]);
      const prepared = ok(outcomes.find(o => o.code === 0) ?? outcomes[0]);
      reject(outcomes.find(o => o.code === 1), 'command_in_progress');
      const other = ok(await call(take('cc-other'), 'authenticated', 3));
      assert.equal(JSON.parse(other.body).data.ownership_version, 0);
      assert.equal(ok(await result(other, 1)).ownership_version, 1);
      assert.equal(JSON.parse(prepared.body).data.ownership_version, 10);
      assert.equal(ok(await result(prepared, 0, 503)).status, 'retryable');
      assert.deepEqual(ok(await call(take())), { ...prepared, reused: true });
      const echo = '{"schema_version":1,"protocol_revision":"1.3","event_id":"cc-echo","type":"ownership.taken","contact_id":"cc-main","conversation_id":"cc-episode-2","data":{"version":11,"crm_seller_id":"73000000-0000-4000-8000-000000000002","source":"crm"}}';
      assert.equal(ok(await call(`SELECT whatsapp_receive_event('${echo}',repeat('b',64));`, 'service_role')).ownership_version, 11);
      assert.equal(ok(await result(prepared, 11)).ownership_version, 11);
      assert.equal(JSON.parse(ok(await call(send(3))).body).data.ownership_version, 11);
    });
    const fixRow = async kind => ok(await call('SELECT whatsapp_conversations();', 'authenticated', 1))
      .find(r => r.conversation_id === `cc-fix-episode-${kind}`);
    const fixTake = id => call(`SELECT whatsapp_chat_command('${id}','chat.take');`, 'authenticated', 1);
    await t.test('S3b correction: existing list and detail agree after confirmation and an equal-version echo', async () => {
      const before = await fixRow('list');
      const detail = `SELECT whatsapp_chat_state('${before.opportunity_id}');`;
      assert.equal(before.owner, 'bot');
      assert.equal(ok(await call(detail, 'authenticated', 1)).owner, before.owner);
      const prepared = ok(await fixTake(before.opportunity_id));
      assert.equal(ok(await result(prepared, 9)).ownership_version, 9);
      const recorded = ok(await call(detail, 'authenticated', 1));
      assert.equal(recorded.owner, 'human');
      const after = await fixRow('list');
      const echo = { schema_version: 1, protocol_revision: '1.3', event_id: 'cc-fix-list-echo', type: 'ownership.taken',
        conversation_id: 'cc-fix-episode-list', contact_id: 'cc-fix-list', data: { version: 9, crm_seller_id: '73000000-0000-4000-8000-000000000001', source: 'crm' } };
      assert.equal(ok(await call(`SELECT whatsapp_receive_event('${JSON.stringify(echo)}',repeat('f',64));`, 'service_role')).ownership_version, 9);
      const afterEcho = await fixRow('list');
      const expected = { ...before, owner: recorded.owner, holder_name: recorded.holder_name };
      assert.deepEqual([after, afterEcho], [expected, expected]);
      assert.deepEqual(ok(await call(detail, 'authenticated', 1)), recorded);
    });
    await t.test('S3b correction: immutable retry preserves the one acknowledgement for the original mapped episode', async () => {
      const before = await fixRow('ack');
      const id = before.opportunity_id;
      const explicit = `SELECT whatsapp_handoff_command('${id}','handoff.acknowledged');`;
      const probe = () => call(explicit, 'authenticated', 1, true);
      const unassigned = ok(await call(`SELECT whatsapp_chat_command('${id}','chat.take');`));
      assert.equal(unassigned.auto_ack, false, 'taking the contact does not grant permission to acknowledge its handoff');
      const refused = ok(await call(`SELECT whatsapp_chat_command_result('${unassigned.event_id}',409,'{"error":"ownership_conflict"}',1);`, 'service_role'));
      assert.deepEqual(refused, { event_id: unassigned.event_id, type: 'chat.take', status: 'rejected', http_status: 409,
        error_code: 'ownership_conflict', ownership_version: 0, owner: 'bot', holder_crm_seller_id: null });
      assert.deepEqual(await fixRow('ack'), before, 'bot rejection leaves ownership and handoff unchanged');
      const direct = ok(await call(take('cc-fix-ack'), 'authenticated', 1, true));
      assert.equal(direct.auto_ack, false, 'starting with a contact ID never selects a handoff');
      const prepared = ok(await fixTake(id));
      const { protocol_revision, data } = JSON.parse(prepared.body);
      assert.equal(protocol_revision, '1.3');
      assert.deepEqual(data, { contact_id: 'cc-fix-ack', crm_seller_id: '73000000-0000-4000-8000-000000000001', ownership_version: 0 });
      assert.equal(ok(await probe()).reused, false, 'nothing queued before confirmation');
      assert.equal(ok(await result(prepared, 0, 503)).status, 'retryable');
      assert.equal(ok(await probe()).reused, false, 'nothing queued after 503');
      const retried = ok(await call(take('cc-fix-ack'), 'authenticated', 1));
      assert.deepEqual(retried, { ...prepared, reused: true });
      assert.equal(ok(await result(retried, 9)).status, 'applied');
      const queued = ok(await probe());
      assert.equal(queued.reused, true, 'exact episode acknowledgement already queued by result RPC');
      assert.deepEqual(JSON.parse(queued.body).data, { handoff_id: 'cc-fix-handoff-ack', crm_seller_id: '73000000-0000-4000-8000-000000000001' });
      const dispatch = `SELECT whatsapp_contact_take_acknowledgement('${retried.event_id}');`;
      reject(await call(dispatch, 'anon'), 'permission denied for function whatsapp_contact_take_acknowledgement');
      reject(await call(dispatch), 'forbidden');
      assert.deepEqual(ok(await probe()), queued, 'wrong actor cannot modify the queued event');
      assert.deepEqual(ok(await call(dispatch, 'authenticated', 1)), queued);
      reject(await call(explicit, 'authenticated', 1), 'command_in_progress');
      assert.equal(ok(await result(queued, 0)).status, 'applied');
      reject(await call(dispatch, 'authenticated', 1), 'no_open_handoff');
      reject(await call(explicit, 'authenticated', 1), 'already_acknowledged');
      const state = ok(await call(`SELECT whatsapp_chat_state('${id}');`, 'authenticated', 1));
      assert.deepEqual(state.handoff, { handoff_id: 'cc-fix-handoff-ack', state: 'acknowledged' });
      assert.equal(state.ownership_version, 9);
    });
    // S3c: «Crear oportunidad» from a contact's conversation, contact.opportunity_linked and its later bot events.
    const q = sql => execFileSync('psql', [...args, '-qAt', '-c', sql], opts).trim();
    const snapshot = () => q(`SELECT concat_ws(',',(SELECT count(*) FROM oportunidades),(SELECT count(*) FROM clientes),
      (SELECT count(*) FROM whatsapp_crm_outbox),(SELECT count(*) FROM whatsapp_lead_links),(SELECT count(*) FROM whatsapp_contacts WHERE customer_id IS NOT NULL))`);
    // Full rows, not just counts: status, bytes, timestamps and links must survive a refusal.
    const fullSnapshot = () => JSON.parse(q(`SELECT jsonb_build_object(${[
      'clientes', 'oportunidades', 'whatsapp_contacts', 'whatsapp_contact_conversations', 'whatsapp_lead_links',
      'whatsapp_event_inbox', 'whatsapp_crm_outbox', 'whatsapp_handoffs', 'notificaciones',
    ].map(table => `'${table}', (SELECT coalesce(jsonb_agg(to_jsonb(r) ORDER BY to_jsonb(r)), '[]'::jsonb) FROM ${table} r)`).join(',')})`));
    const finishedStages = ['entregada', 'prod_finalizado', 'rev_entregado', 'rev_postventa'];
    const create = (conversation, title = 'Ventanal living', modality = 'instalacion') =>
      `SELECT whatsapp_contact_opportunity_create('${conversation}','${title}','Suministro','${modality}','2026-12-15');`;
    const notice = id => `SELECT whatsapp_contact_opportunity_notice('${id}');`;
    const linkedResult = (event, status, response) =>
      call(`SELECT whatsapp_chat_command_result('${event.event_id}',${status},'${JSON.stringify(response)}',1);`, 'service_role');
    const outboxStatus = id => q(`SELECT status FROM whatsapp_crm_outbox WHERE event_id='${id}'`);
    const receive = (e, role = 'service_role') => call(`SELECT whatsapp_receive_event('${JSON.stringify(e)}',repeat(md5('${JSON.stringify(e)}'),2));`, role);
    const seller2 = '73000000-0000-4000-8000-000000000002';
    let created; let known;
    await t.test('S3c: only active sellers and admins create; refusals change nothing', async () => {
      const before = snapshot();
      reject(await call(create('co-episode-new'), 'anon'), 'permission denied for function whatsapp_contact_opportunity_create');
      for (const user of [4, 5]) reject(await call(create('co-episode-new'), 'authenticated', user), 'forbidden');
      reject(await call(create('co-legacy')), 'contact_not_linked');
      reject(await call(create('co-unknown')), 'contact_not_linked');
      reject(await call(create('cc-episode-1')), 'opportunity_exists');
      reject(await call(create('cc-episode-2')), 'opportunity_exists'); // the customer already has an open opportunity
      reject(await call(create('co-episode-new', ' ')), 'invalid_title');
      reject(await call(create('co-episode-new', 'X', 'otra')), 'invalid_modality');
      assert.equal(snapshot(), before);
    });
    await t.test('S3c: creation is atomic: new customer, opportunity, link and exact outbox bytes', async () => {
      const before = snapshot().split(',').map(Number);
      created = ok(await call(create('co-episode-new')));
      const { opportunity_id: id, code, event_id: eid, body, reused } = created;
      assert.equal(code, `OP-WA-${id}`); assert.equal(reused, false);
      const e = JSON.parse(body);
      assert.match(e.occurred_at, /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/);
      assert.equal(body, `{"schema_version":1,"protocol_revision":"1.3","event_id":"${eid}","type":"contact.opportunity_linked","occurred_at":"${e.occurred_at}","data":{"contact_id":"co-new","crm_opportunity_id":"${id}","crm_seller_id":"${seller2}"}}`);
      assert.deepEqual(JSON.parse(q(`SELECT row_to_json(x) FROM (SELECT o.titulo,o.tipo_venta,o.modalidad_requerimiento,o.fecha_limite,o.origen,o.asignado_a,o.estado_pipeline,
        c.nombre,c.telefono,k.customer_id=c.id AS contact_customer,w.status,w.type,w.contact_id,w.opportunity_id,w.conversation_id,w.body=$b$${body}$b$ AS same_body
        FROM oportunidades o JOIN clientes c ON c.id=o.cliente_id JOIN whatsapp_contacts k ON k.contact_id='co-new'
        JOIN whatsapp_crm_outbox w ON w.event_id='${eid}' WHERE o.id='${id}') x`)), {
        titulo: 'Ventanal living', tipo_venta: 'Suministro', modalidad_requerimiento: 'instalacion', fecha_limite: '2026-12-15', origen: 'WhatsApp',
        asignado_a: seller2, estado_pipeline: 'nueva', nombre: 'Nueva Cliente', telefono: '+56966660001', contact_customer: true,
        status: 'sending', type: 'contact.opportunity_linked', contact_id: 'co-new', opportunity_id: id, conversation_id: null, same_body: true });
      assert.deepEqual(snapshot().split(',').map(Number), before.map((n, i) => n + [1, 1, 1, 1, 1][i]));
      const row = ok(await call('SELECT whatsapp_conversations();')).find(r => r.conversation_id === 'co-episode-new');
      assert.deepEqual([row.opportunity_id, row.code, row.title, row.contact_name], [id, code, 'Ventanal living', 'Nueva Cliente'], 'the list shows the opportunity');
      assert.equal((await call(`SELECT whatsapp_lead_panel('${id}') IS NULL;`)).stdout, 't\n', 'no captured bot lead yet');
      reject(await call(create('co-episode-new')), 'opportunity_exists');
    });
    await t.test('S3c: an existing customer is reused; the admin is the seller', async () => {
      const clients = q('SELECT count(*) FROM clientes');
      known = ok(await call(create('co-episode-known', 'Cierre terraza', 'solo_material'), 'authenticated', 3));
      assert.equal(q(`SELECT cliente_id||' '||asignado_a||' '||modalidad_requerimiento FROM oportunidades WHERE id='${known.opportunity_id}'`),
        '75000000-0000-4000-8000-000000000001 73000000-0000-4000-8000-000000000003 solo_material');
      assert.equal(q('SELECT count(*) FROM clientes'), clients);
      const row = ok(await call('SELECT whatsapp_conversations();')).find(r => r.conversation_id === 'co-episode-known');
      assert.deepEqual([row.contact_name, row.phone], ['Cliente Conocido', '+56966660002']);
      assert.equal(q("SELECT telefono FROM clientes WHERE id='75000000-0000-4000-8000-000000000001'"), '+56 9 6666 0002');
    });
    await t.test('S3c/S3c.3: result mapping, role-specific notice visibility, and contact-isolated resend', async () => {
      reject(await call(notice(created.opportunity_id)), 'command_in_progress');
      const mapped = async (status, response) => ok(await call(`SELECT whatsapp_chat_command_result('${known.event_id}',${status},'${JSON.stringify(response)}',1);`, 'service_role', 2, true));
      assert.deepEqual([await mapped(409, { error: 'identity_conflict' }), await mapped(422, { error: 'unknown_contact' })].map(r => [r.type, r.status, r.http_status, r.error_code]),
        [['contact.opportunity_linked', 'rejected', 409, 'identity_conflict'], ['contact.opportunity_linked', 'rejected', 422, 'unknown_contact']]);
      assert.equal(ok(await linkedResult(known, 'NULL', {})).status, 'retryable');
      assert.equal(ok(await linkedResult(created, 503, { error: 'unavailable' })).status, 'retryable');
      assert.notEqual(created.event_id, known.event_id);
      assert.notEqual(created.body, known.body);
      assert.deepEqual([created, known].map(event => JSON.parse(event.body).data.contact_id), ['co-new', 'co-known']);
      const taken = ok(await call(take('co-new')));
      assert.equal(JSON.parse(taken.body).type, 'chat.take');
      assert.equal(ok(await result(taken, 1)).ownership_version, 1);
      assert.equal(outboxStatus(created.event_id), 'retryable', 'a contact command does not abandon the notice');
      const state = ok(await call(`SELECT whatsapp_chat_state('${created.opportunity_id}');`));
      assert.deepEqual([state.owner, state.last_command.type, state.last_command.status], ['human', 'chat.take', 'applied']);
      const list = 'SELECT whatsapp_conversations();';
      const contactRows = rows => [created, known].map(({ opportunity_id }) => rows.find(r => r.opportunity_id === opportunity_id));
      const pendingLinks = [
        { can_create: false, notice: { status: 'retryable', http_status: 503, error_code: 'unavailable' } },
        { can_create: false, notice: { status: 'retryable', http_status: null, error_code: null } },
      ];
      const beforeRefusals = fullSnapshot();
      let legacyRows;
      for (const user of [1, 2, 3]) { // Another seller, the creator of A, and admin.
        const rows = ok(await call(list, 'authenticated', user));
        const projected = contactRows(rows);
        assert.deepEqual(projected.map(r => r.opportunity_link), pendingLinks);
        const serialized = JSON.stringify(rows);
        assert.doesNotMatch(serialized, /"(?:event_id|body)"\s*:/);
        for (const pending of [created, known]) {
          assert.ok(!serialized.includes(pending.event_id));
          assert.ok(!serialized.includes(JSON.stringify(pending.body)));
        }
        legacyRows = projected.map(({ opportunity_link: _link, ...row }) => row);
      }
      const finance = '71000000-0000-4000-8000-000000000004'; // Conversation identity fixture.
      for (const user of [4, finance]) { // Active worker and finance retain the legacy list.
        const rows = ok(await call(list, 'authenticated', user));
        assert.deepEqual(contactRows(rows), legacyRows);
        assert.ok(rows.every(row => !('opportunity_link' in row)));
        reject(await call(notice(created.opportunity_id), 'authenticated', user), 'forbidden');
        assert.deepEqual(fullSnapshot(), beforeRefusals);
      }
      for (const user of [5, 9]) { // Inactive and unmapped identities cannot read the list at all.
        reject(await call(list, 'authenticated', user), 'forbidden');
        reject(await call(notice(created.opportunity_id), 'authenticated', user), 'forbidden');
        assert.deepEqual(fullSnapshot(), beforeRefusals);
      }
      for (const role of ['anon', 'service_role']) {
        reject(await call(list, role), 'permission denied for function whatsapp_conversations');
        reject(await call(notice(created.opportunity_id), role), 'permission denied for function whatsapp_contact_opportunity_notice');
        assert.deepEqual(fullSnapshot(), beforeRefusals);
      }
      const preparedRetry = ({ opportunity_id, event_id, body }) => ({ opportunity_id, event_id, body, reused: true });
      const knownOutbox = () => fullSnapshot().whatsapp_crm_outbox.find(row => row.event_id === known.event_id);
      const otherBefore = knownOutbox();
      assert.equal(otherBefore.status, 'retryable');
      assert.deepEqual(ok(await call(notice(created.opportunity_id), 'authenticated', 1)), preparedRetry(created));
      assert.equal(outboxStatus(created.event_id), 'sending');
      assert.deepEqual(knownOutbox(), otherBefore, 'resending A does not write any field of B’s notice');
      assert.deepEqual(contactRows(ok(await call(list)))[1].opportunity_link, pendingLinks[1]);
      assert.deepEqual(ok(await call(notice(known.opportunity_id), 'authenticated', 3)), preparedRetry(known));
      assert.equal(ok(await linkedResult(known, 200, { result: 'duplicate' })).status, 'applied');
      assert.equal(ok(await linkedResult(created, 200, { result: 'applied' })).status, 'applied');
      reject(await call(notice(created.opportunity_id)), 'nothing_to_resend');
    });
    await t.test('S3c: later bot lead.qualified/handoff.created with that crm_opportunity_id attach to it', async () => {
      const opportunities = q('SELECT count(*) FROM oportunidades');
      const lead = (eid, contact, conversation, data) => ({ schema_version: 1, protocol_revision: '1.3', event_id: eid, type: 'lead.qualified', contact_id: contact, conversation_id: conversation,
        data: { lead_id: `co-lead-${contact}`, revision: 1, name: 'Bot name', rut: `co-bot-rut-${contact}`, title: 'Bot title', requirement: 'Glass', crm_seller_id: seller2, ...data } });
      const attach = lead('co-lead-new-1', 'co-new', 'co-episode-new', { phone: '+56966660001', crm_opportunity_id: created.opportunity_id });
      const customer = q(`SELECT cliente_id FROM oportunidades WHERE id='${created.opportunity_id}'`);
      const expected = { event_id: attach.event_id, crm_customer_id: customer, crm_opportunity_id: created.opportunity_id, status: 'updated' };
      assert.deepEqual(ok(await receive(attach)), expected);
      assert.deepEqual(ok(await receive(attach)), { ...expected, status: 'duplicate' });
      assert.equal(q(`SELECT titulo FROM oportunidades WHERE id='${created.opportunity_id}'`), 'Ventanal living', 'the seller\'s fields are kept');
      const panel = ok(await call(`SELECT whatsapp_lead_panel('${created.opportunity_id}');`));
      assert.equal(panel.lead_id, 'co-lead-co-new'); assert.equal(panel.revision, 1);
      assert.ok(panel.corrections.some(c => c.field === 'titulo' && c.after === 'Bot title'), 'bot values wait for review');
      const other = { ...lead('co-lead-new-2', 'co-new', 'co-episode-new', { phone: '+56966660001', crm_opportunity_id: '00000000-0000-4000-8000-0000000000aa' }) };
      other.data.lead_id = 'co-lead-other';
      reject(await receive(other), 'invalid_opportunity');
      reject(await receive(lead('co-lead-new-3', 'co-new', 'co-episode-new', { phone: '+56966660001', revision: 2, crm_opportunity_id: known.opportunity_id })), 'identity_conflict');
      reject(await receive(lead('co-lead-new-4', 'co-new', 'co-episode-new', { phone: '+56966660001', crm_opportunity_id: 'nope' })), 'invalid_event');
      const plain = lead('co-lead-known-1', 'co-known', 'co-episode-known', { phone: '+56966660002' });
      assert.equal(ok(await receive(plain)).crm_opportunity_id, known.opportunity_id, 'without the id, the conversation\'s CRM opportunity is used');
      const handoff = { schema_version: 1, protocol_revision: '1.3', event_id: 'co-known-handoff', type: 'handoff.created', contact_id: 'co-known', conversation_id: 'co-episode-known',
        data: { handoff_id: 'co-known-handoff', kind: 'commercial', area: 'sales', reason: 'human_requested', priority: 'alta', description: 'Back again', crm_opportunity_id: known.opportunity_id } };
      assert.deepEqual(ok(await receive(handoff)), { event_id: 'co-known-handoff', external_handoff_id: 'co-known-handoff', crm_case_id: null,
        crm_opportunity_id: known.opportunity_id, status: 'associated', routing_status: 'routed' });
      assert.equal(q('SELECT count(*) FROM oportunidades'), opportunities, 'no new opportunity');
    });
    await t.test('S3c: a fresh Conversations read shows a persisted retry without disclosing the stored payload', async () => {
      const pending = ok(await call(create('co-episode-retry')));
      assert.equal(ok(await linkedResult(pending, 503, { error: 'unavailable' })).status, 'retryable');
      const list = () => call('SELECT whatsapp_conversations();');
      const fresh = () => list().then(ok).then(rows => rows.find(row => row.opportunity_id === pending.opportunity_id));
      const row = await fresh();
      assert.equal(row.opportunity_link?.can_create, false);
      assert.deepEqual(row.opportunity_link?.notice, { status: 'retryable', http_status: 503, error_code: 'unavailable' });
      assert.ok(!JSON.stringify(row).includes(pending.event_id));
      const worker = ok(await call('SELECT whatsapp_conversations();', 'authenticated', 4)).find(r => r.opportunity_id === pending.opportunity_id);
      const { opportunity_link: _link, ...legacyShape } = row;
      assert.deepEqual(worker, legacyShape, 'non-sellers retain the prior shape');
      assert.ok(!('opportunity_link' in ok(await list()).find(r => r.conversation_id === 'co-legacy')), 'legacy rows retain the prior shape');
      reject(await call('SELECT whatsapp_conversations();', 'anon'), 'permission denied for function whatsapp_conversations');
      const before = await fresh();
      reject(await call(notice(pending.opportunity_id), 'authenticated', 4), 'forbidden');
      assert.deepEqual(await fresh(), before);
      assert.deepEqual(ok(await call(notice(pending.opportunity_id))), { opportunity_id: pending.opportunity_id, event_id: pending.event_id, body: pending.body, reused: true });
      assert.equal(ok(await linkedResult(pending, 200, { result: 'duplicate' })).status, 'applied');
      assert.deepEqual((await fresh()).opportunity_link.notice, { status: 'applied', http_status: 200, error_code: null });
    });
    await t.test('S3c.2: all four finished stages permit another sale on the same episode without retargeting late events', async () => {
      const conversation = 'co-episode-new';
      const alternative = { schema_version: 1, protocol_revision: '1.3', event_id: 'co-new-alt', type: 'contact.state', contact_id: 'co-new',
        data: { state_version: 1, state: 'qualifying', conversation_id: 'co-episode-alt', changed_at: '2026-11-27T12:00:00Z' } };
      ok(await receive(alternative));
      const rows = async () => ok(await call('SELECT whatsapp_conversations();')).filter(row => row.conversation_id === conversation);
      const customer = q(`SELECT cliente_id FROM oportunidades WHERE id='${created.opportunity_id}'`);
      let current = created;
      let firstReplacement;
      for (const stage of finishedStages) {
        const before = { stored: fullSnapshot(), rows: await rows() };
        reject(await call(create('co-episode-alt')), 'opportunity_exists');
        assert.deepEqual({ stored: fullSnapshot(), rows: await rows() }, before, `blocked across episodes before ${stage}`);
        q(`UPDATE oportunidades SET estado_pipeline='${stage}' WHERE id='${current.opportunity_id}'`);
        assert.equal((await rows())[0].opportunity_link.can_create, true);
        const next = ok(await call(create(conversation, `Nueva después de ${stage}`)));
        assert.deepEqual((await rows()).map(row => row.opportunity_id), [next.opportunity_id]);
        assert.equal(JSON.parse(next.body).data.crm_opportunity_id, next.opportunity_id);
        if (!firstReplacement) {
          firstReplacement = next;
          assert.equal(ok(await linkedResult(next, 503, { error: 'unavailable' })).status, 'retryable');
        }
        current = next;
      }
      const late = { schema_version: 1, protocol_revision: '1.3', event_id: 'co-late-old-lead', type: 'lead.qualified', contact_id: 'co-new', conversation_id: conversation,
        data: { lead_id: 'co-lead-co-new', revision: 2, name: 'Bot name', title: 'Old correction', requirement: 'Glass', crm_seller_id: seller2,
          phone: '+56966660001', crm_opportunity_id: created.opportunity_id } };
      const opportunities = q('SELECT count(*) FROM oportunidades');
      const oldResult = { event_id: late.event_id, crm_customer_id: customer, crm_opportunity_id: created.opportunity_id, status: 'updated' };
      assert.deepEqual(ok(await receive(late)), oldResult);
      assert.deepEqual(ok(await receive(late)), { ...oldResult, status: 'duplicate' });
      const firstLead = { ...late, event_id: 'co-first-replacement-lead', data: { ...late.data, revision: 1,
        lead_id: 'co-first-replacement-lead', crm_opportunity_id: firstReplacement.opportunity_id } };
      assert.deepEqual(ok(await receive(firstLead)), { ...oldResult, event_id: firstLead.event_id, crm_opportunity_id: firstReplacement.opportunity_id });
      q("UPDATE whatsapp_handoffs SET state='resolved' WHERE external_handoff_id='co-new-handoff'");
      const handoff = { ...late, event_id: 'co-late-old-handoff', type: 'handoff.created', data: {
        handoff_id: 'co-late-old-handoff', kind: 'commercial', area: 'sales', reason: 'human_requested', priority: 'alta', description: 'Old sale',
        crm_opportunity_id: created.opportunity_id } };
      assert.deepEqual(ok(await receive(handoff)), { event_id: handoff.event_id, external_handoff_id: handoff.data.handoff_id,
        crm_case_id: null, crm_opportunity_id: created.opportunity_id, status: 'associated', routing_status: 'routed' });
      assert.deepEqual((await rows()).map(row => row.opportunity_id), [current.opportunity_id]);
      assert.equal(q('SELECT count(*) FROM oportunidades'), opportunities);
      const manage = id => `SELECT whatsapp_handoff_command('${id}','handoff.acknowledged');`;
      const beforeManage = snapshot();
      reject(await call(manage(current.opportunity_id)), 'no_open_handoff');
      assert.equal(snapshot(), beforeManage);
      assert.equal(JSON.parse(ok(await call(manage(created.opportunity_id), 'authenticated', 2, true)).body).data.handoff_id, handoff.data.handoff_id);
      assert.equal(ok(await call(`SELECT whatsapp_chat_state('${current.opportunity_id}');`)).handoff, null);
      assert.equal(ok(await linkedResult(current, 503, { error: 'unavailable' })).status, 'retryable');
      const beforeResend = await rows();
      for (const old of [created, firstReplacement]) reject(await call(notice(old.opportunity_id)), 'nothing_to_resend');
      assert.deepEqual(await rows(), beforeResend);
      assert.deepEqual(ok(await call(notice(current.opportunity_id))), { opportunity_id: current.opportunity_id, event_id: current.event_id, body: current.body, reused: true });
    });
    await t.test('S3c.3: each finished stage permits a new sale in a different mapped conversation', async () => {
      // A test-local contact keeps this chain independent of the same-episode and late-event cases.
      const contact_id = 'co-cross-episode';
      const base = { schema_version: 1, protocol_revision: '1.3', contact_id };
      assert.deepEqual(ok(await receive({ ...base, event_id: `${contact_id}-upsert`, type: 'contact.upserted',
        data: { revision: 1, phone: '+56966660005', name: 'Cross episode fixture' } })),
      { event_id: `${contact_id}-upsert`, result: 'applied' });
      const mapEpisode = async version => {
        const conversation_id = `${contact_id}-${version}`;
        const event_id = `${conversation_id}-state`;
        assert.deepEqual(ok(await receive({ ...base, event_id, type: 'contact.state', data: {
          state_version: version, state: 'qualifying', conversation_id, changed_at: '2026-11-27T12:00:00Z',
        } })), { event_id, result: 'applied' });
        return conversation_id;
      };
      const firstEpisode = await mapEpisode(1);
      let current = ok(await call(create(firstEpisode)));
      const customerFor = ({ opportunity_id }) => q(`SELECT cliente_id FROM oportunidades WHERE id='${opportunity_id}'`);
      const customer = customerFor(current);
      assert.ok(customer);
      const expectedLinks = [[firstEpisode, current.opportunity_id]];
      for (const [index, stage] of finishedStages.entries()) {
        const episode = await mapEpisode(index + 2);
        q(`UPDATE oportunidades SET estado_pipeline='${stage}' WHERE id='${current.opportunity_id}'`);
        const counts = snapshot().split(',').map(Number);
        const next = ok(await call(create(episode, `Otra conversación después de ${stage}`)));
        assert.equal(next.reused, false, stage);
        assert.notEqual(next.opportunity_id, current.opportunity_id, stage);
        assert.equal(customerFor(next), customer, stage);
        const envelope = JSON.parse(next.body);
        assert.deepEqual([envelope.type, envelope.event_id, envelope.data], [
          'contact.opportunity_linked', next.event_id, { contact_id, crm_opportunity_id: next.opportunity_id, crm_seller_id: seller2 },
        ], stage);
        const rows = ok(await call('SELECT whatsapp_conversations();'));
        const nextRow = rows.find(r => r.conversation_id === episode);
        assert.deepEqual(nextRow.opportunity_link, { can_create: false,
          notice: { status: 'unrecorded', http_status: null, error_code: null } }, stage);
        expectedLinks.push([episode, next.opportunity_id]);
        assert.deepEqual(rows.filter(r => r.conversation_id.startsWith(`${contact_id}-`))
          .map(r => [r.conversation_id, r.opportunity_id]).sort(), expectedLinks, stage);
        assert.deepEqual(snapshot().split(',').map(Number), counts.map((n, i) => n + [1, 0, 1, 1, 0][i]), stage);
        current = next;
      }
    });
    const inboxMigration = 'supabase/migrations/20261127130000_whatsapp_contact_inbox.sql';
    execFileSync('psql', [...args, '-f', resolve(inboxMigration)], opts);
    execFileSync('psql', [...args, '-f', resolve('supabase/migrations/20261127140000_whatsapp_guarded_handoff_commands.sql')], opts);
    execFileSync('psql', [...args, '-f', resolve('supabase/migrations/20261128190000_whatsapp_explicit_episode_handoffs.sql')], opts);
    execFileSync('psql', [...args, '-f', resolve('supabase/tests/whatsapp_contact_inbox.sql')], opts);
    const inbox = 'SELECT whatsapp_contact_inbox();';
    const history = id => `SELECT whatsapp_contact_history('${id}');`;
    const contactState = id => `SELECT whatsapp_contact_inbox_chat_state('${id}');`;
    const rowsFor = async (user = 2) => ok(await call(inbox, 'authenticated', user));
    const findContact = (rows, id) => rows.find(r => r.contact_id === id);
    await t.test('S3d.1: contact order is state, descending progress, inbound time (nulls last), then stable key', async () => {
      const ids = ['ready', 'handoff', 'held', 'progress', 'newer', 'a', 'b', 'null', 'low', 'idle', 'upsert'];
      const readRanked = async () => (await rowsFor()).filter(r => ids.some(id => r.contact_id === `ci-${id}`));
      const rows = await readRanked();
      assert.deepEqual(rows.map(r => r.contact_id), ids.map(id => `ci-${id}`));
      assert.deepEqual(rows.map(r => r.state), ['ready_to_quote', 'handed_off', 'seller_held',
        ...Array(6).fill('qualifying'), 'idle', null]);
      assert.deepEqual(rows.map(r => r.progress), [0, 100, 100, 90, 40, 40, 40, 40, 10, 100, null]);
      assert.equal(rows[0].stage, 'unknown_stage');
      assert.equal(findContact(rows, 'ci-null').last_inbound_at, null);
      assert.equal(new Date(findContact(rows, 'ci-newer').last_inbound_at).toISOString(), '2026-10-17T12:00:00.123Z');
      const outbound = { message_id: 'ci-out', direction: 'outbound', sender: 'seller', text: 'New outbound',
        sent_at: '2026-11-28T15:00:00Z', crm_seller_id: seller2 };
      const event_id = 'ci-out-event';
      assert.equal(ok(await receive({ schema_version: 1, protocol_revision: '1.3', type: 'message.new', event_id,
        contact_id: 'ci-b', conversation_id: 'ci-ep-y', data: outbound })).status, 'created');
      const { message_id: _id, crm_seller_id: _seller, ...preview } = outbound;
      assert.deepEqual(await readRanked(), rows.map(r => r.contact_id === 'ci-b' ? { ...r, last_message: preview } : r));
    });
    await t.test('S3d: grouping preserves legacy rows and exposes real aliases without choosing among competing contexts', async () => {
      assert.equal(findContact(await rowsFor(), 'ci-handoff').context, null);
      const handoff = episode => ({ schema_version: 1, protocol_revision: '1.3', event_id: `ci-h-${episode}`, type: 'handoff.created',
        contact_id: 'ci-handoff', conversation_id: episode, data: { handoff_id: `handoff-${episode}`, kind: 'commercial', area: 'sales',
          reason: 'human_requested', priority: 'alta', description: 'Needs a seller', crm_seller_id: seller2, phone: '+56912341237' } });
      assert.equal(ok(await receive(handoff('ci-ep-h'))).routing_status, 'routed');
      const single = findContact(await rowsFor(), 'ci-handoff');
      assert.deepEqual(single.context, { conversation_id: 'ci-ep-h', opportunity_id: null });
      assert.equal(ok(await receive(handoff('ci-ep-h2'))).routing_status, 'routed');
      const rows = await rowsFor();
      const ids = rows.filter(r => r.kind === 'contact').map(r => r.contact_id);
      assert.equal(new Set(ids).size, ids.length);
      const mappedEpisodes = new Set(rows.flatMap(r => r.episode_ids ?? []));
      const old = ok(await call('SELECT whatsapp_conversations();'));
      assert.deepEqual(rows.filter(r => r.kind === 'legacy').map(r => r.legacy), old.filter(r => !mappedEpisodes.has(r.conversation_id)));
      const grouped = findContact(rows, 'ci-handoff');
      assert.deepEqual(grouped.episode_ids, ['ci-ep-h', 'ci-ep-h2']);
      assert.equal(grouped.context, null);
      assert.deepEqual(grouped.handoffs, grouped.episode_ids.map(id => ({ conversation_id: id, opportunity_id: null,
        handoff_id: `handoff-${id}`, state: 'notified' })));
      const cross = findContact(rows, 'co-cross-episode');
      assert.equal(cross.context, null);
      assert.deepEqual(cross.episode_ids, ['co-cross-episode-1', 'co-cross-episode-2', 'co-cross-episode-3', 'co-cross-episode-4', 'co-cross-episode-5']);
      assert.deepEqual(cross.contexts.map(r => [r.conversation_id, r.opportunity_id]),
        old.filter(r => cross.episode_ids.includes(r.conversation_id)).map(r => [r.conversation_id, r.opportunity_id]).sort());
      assert.equal(cross.opportunity_link.can_create, false);
      const bare = findContact(rows, 'ci-upsert');
      assert.deepEqual([bare.kind, bare.contact_name, bare.phone, bare.state, bare.stage, bare.episode_ids, bare.contexts, bare.context, bare.last_message, bare.opportunity_link],
        ['contact', 'Solo contacto', '+56912341234', null, null, [], [], null, null, { can_create: false }]);
      const stateOnly = findContact(rows, 'ci-ready');
      assert.deepEqual([stateOnly.contexts, stateOnly.episode_ids, stateOnly.opportunity_link], [[], ['ci-ep-a'], { can_create: true }]);
      const held = findContact(rows, 'cc-main');
      assert.deepEqual([held.state, held.owner, held.holder_name], ['qualifying', 'human', 'Seller 2']);
      assert.equal(findContact(rows, 'ci-held').owner, 'bot', 'display state does not confer ownership');
      const late = findContact(rows, 'co-new');
      assert.deepEqual(late.handoffs, [{ conversation_id: 'co-episode-new', opportunity_id: created.opportunity_id,
        handoff_id: 'co-late-old-handoff', state: 'notified' }]);
      assert.equal(late.context, null, 'the old handoff cannot silently inherit the current sale');
    });
    await t.test('S3d: history isolates mapped episodes, preserves legacy messages and interleaves closed leads', async () => {
      const closed = ok(await call(history('wa-t-contact-4')));
      const won = { kind: 'closed_lead', conversation_id: 'wa-t-conv-4', lead_id: 'c13-lead-3', outcome: 'won',
        title: 'Ventana', requirement: 'Ventana 1x1' };
      const lost = { kind: 'closed_lead', conversation_id: 'ci-ep-history', lead_id: 'ci-closed-lead', outcome: 'lost',
        title: 'Lost', requirement: 'Closed requirement' };
      const second = { kind: 'message', conversation_id: 'ci-ep-history', message_id: 'ci-msg-second', direction: 'inbound',
        sender: 'customer', text: 'ci-msg-second', sent_at: '2026-10-17T12:00:00Z', crm_seller_id: null, seller_name: null };
      const first = { ...second, conversation_id: 'wa-t-conv-4', message_id: 'c13-m-2', text: 'Hola', sent_at: '2026-10-01T12:00:00Z' };
      assert.deepEqual(closed.map(({ closed_at, ...entry }) => closed_at ? { ...entry, closed_at: new Date(closed_at).toISOString() } : entry),
        [first, { ...won, closed_at: '2026-10-15T10:00:00.000Z' }, second, { ...lost, closed_at: '2026-10-18T10:00:00.000Z' }]);
      const one = findContact(await rowsFor(), 'wa-t-contact-1');
      const actual = ok(await call(history('wa-t-contact-1')));
      assert.deepEqual(actual.map(entry => [entry.message_id, entry.seller_name]), [['ci-legacy-seller', 'Seller 2']]);
      assert.deepEqual(actual.map(({ kind, conversation_id, ...entry }) => entry),
        ok(await call(`SELECT whatsapp_opportunity_messages('${one.context.opportunity_id}');`)));
      assert.deepEqual(ok(await call(history('wa-t-contact-4'), 'authenticated', 4)), closed);
      assert.deepEqual(ok(await call(history('ci-upsert'))), []);
      for (const sql of [history('co-legacy'), contactState('co-legacy')]) {
        assert.deepEqual(await call(sql), { code: 0, stdout: '\n', stderr: '' });
      }
    });
    await t.test('S3d: notice and contact ownership reads use existing safe role and retry scopes', async () => {
      const pending = ok(await call(create('ci-ep-notice')));
      assert.equal(ok(await linkedResult(pending, 503, { error: 'unavailable' })).status, 'retryable');
      const takePending = ok(await call(take('ci-upsert')));
      assert.equal(ok(await result(takePending, 0, 503)).status, 'retryable');
      const before = fullSnapshot();
      assert.equal(ok(await call(contactState('ci-upsert'))).last_command.status, 'retryable');
      const held = async user => ok(await call(contactState('cc-main'), 'authenticated', user));
      for (const [user, canRelease] of [[1, false], [2, true], [3, true], [4, false]]) {
        const state = await held(user);
        assert.deepEqual([state.owner, state.holder_name, state.ownership_version, state.can_take, state.can_release],
          ['human', 'Seller 2', 11, false, canRelease]);
      }
      const linked = { can_create: false, notice: { status: 'retryable', http_status: 503, error_code: 'unavailable' } };
      for (const user of [1, 2, 3, 4, '71000000-0000-4000-8000-000000000004']) {
        const rows = await rowsFor(user);
        const row = findContact(rows, 'ci-notice');
        const allowed = [1, 2, 3].includes(user);
        assert.deepEqual(row.context, { conversation_id: 'ci-ep-notice', opportunity_id: pending.opportunity_id });
        assert.deepEqual(row.contexts[0].opportunity_link, allowed ? linked : undefined);
        assert.deepEqual(row.opportunity_link, allowed ? { can_create: false } : undefined);
        const state = ok(await call(contactState('ci-upsert'), 'authenticated', user));
        assert.deepEqual([state.owner, state.can_take, state.can_release, state.last_command?.status, state.handoff, state.can_manage_handoff],
          ['bot', allowed, false, allowed ? 'retryable' : undefined, null, false]);
        const serialized = JSON.stringify([rows, state]);
        assert.doesNotMatch(serialized, /"(?:event_id|body|content|last_response|bot_requirement)"\s*:/);
        for (const prepared of [pending, takePending]) assert.ok(!serialized.includes(prepared.event_id));
      }
      for (const sql of [inbox, history('ci-upsert'), contactState('ci-upsert')]) {
        for (const role of ['anon', 'service_role']) reject(await call(sql, role), `permission denied for function ${sql.split(/[ (]/)[1]}`);
        for (const user of [5, 9]) reject(await call(sql, 'authenticated', user), 'forbidden');
      }
      assert.deepEqual(fullSnapshot(), before);
      assert.deepEqual(ok(await call(take('ci-upsert'))), { ...takePending, reused: true });
      const { code: _code, ...noticeIdentity } = pending;
      assert.deepEqual(ok(await call(notice(pending.opportunity_id))), { ...noticeIdentity, reused: true });
    });
    for (const linked of [false, true]) {
      await t.test(`S3d.2: exact case guard for ${linked ? 'opportunity' : 'conversation'} alias`, async () => {
        const contact_id = `guard-contact-${linked}`;
        const conversation_id = `guard-episode-${linked}`;
        const envelope = { schema_version: 1, protocol_revision: '1.3', contact_id, conversation_id };
        const phone = linked ? '+56934892771' : '+56934892772';
        const opportunityId = linked ? ok(await receive({ ...envelope, event_id: 'guard-lead', type: 'lead.qualified',
          data: { lead_id: 'guard-lead', revision: 1, phone, rut: 'guard-rut', name: 'Guard fixture', title: 'Guard fixture', requirement: 'Glass', crm_seller_id: seller2 },
        })).crm_opportunity_id : null;
        const open = async id => {
          const event = { ...envelope, event_id: id, type: 'handoff.created', data: { handoff_id: id, kind: 'commercial', area: 'sales',
            reason: 'human_requested', priority: 'alta', description: 'Guard fixture',
            ...(linked ? { crm_opportunity_id: opportunityId } : { crm_seller_id: seller2, phone }) } };
          assert.equal(ok(await receive(event)).routing_status, 'routed');
          const contact = findContact(await rowsFor(), contact_id);
          assert.deepEqual(contact.handoffs, [{ conversation_id, opportunity_id: opportunityId, handoff_id: id, state: 'notified' }]);
        };
        const fn = linked ? 'whatsapp_handoff_command' : 'whatsapp_conversation_handoff_command';
        const cmd = (type, id) => `SELECT ${fn}('${opportunityId ?? conversation_id}','handoff.${type}'${id === undefined ? '' : id === null ? ',NULL' : `,'${id}'`});`;
        const ack = 'acknowledged', resolveCase = 'resolved';
        const selected = `guard-selected-${linked}`, replacement = `guard-replacement-${linked}`;
        const refuse = async (sql, error, role = 'authenticated', user = 2) => {
          const before = fullSnapshot();
          reject(await call(sql, role, user), error);
          assert.deepEqual(fullSnapshot(), before, 'refusal changes no stored rows');
        };
        const verify = (prepared, type, id) => {
          const event = JSON.parse(prepared.body);
          assert.deepEqual(event, { schema_version: 1, protocol_revision: '1.2', event_id: prepared.event_id,
            type: `handoff.${type}`, occurred_at: event.occurred_at, data: { handoff_id: id, crm_seller_id: seller2 } });
          const row = fullSnapshot().whatsapp_crm_outbox.find(row => row.event_id === prepared.event_id);
          assert.deepEqual([row.handoff_id, row.conversation_id, row.opportunity_id, row.status, row.body],
            [id, conversation_id, opportunityId, 'sending', prepared.body]);
        };
        await open(selected);
        await refuse(cmd(ack, selected), `permission denied for function ${fn}`, 'anon');
        await refuse(cmd(resolveCase, selected), `permission denied for function ${fn}`, 'service_role');
        await refuse(cmd(ack, selected), 'forbidden', 'authenticated', 1);
        await refuse(cmd(resolveCase, selected), 'forbidden', 'authenticated', 4);
        await refuse(cmd(ack, null), 'invalid_command');
        const preparedAck = ok(await call(cmd(ack, selected)));
        verify(preparedAck, ack, selected);
        assert.equal(ok(await linkedResult(preparedAck, 503, {})).status, 'retryable');
        const retried = ok(await call(cmd(ack, selected)));
        assert.deepEqual(retried, { ...preparedAck, reused: true });
        verify(retried, ack, selected);
        assert.equal(ok(await linkedResult(retried, 200, { result: 'applied' })).status, 'applied');
        const preparedResolve = ok(await call(cmd(resolveCase, selected)));
        verify(preparedResolve, resolveCase, selected);
        assert.equal(ok(await linkedResult(preparedResolve, 200, { result: 'applied' })).status, 'applied');
        for (const action of [ack, resolveCase]) await refuse(cmd(action, selected), 'no_open_handoff');
        await open(replacement);
        for (const action of [ack, resolveCase]) await refuse(cmd(action, selected), 'handoff_changed');
        // The absent-field command still targets the currently open case. An old click must
        // neither claim its retryable row nor report the replacement's command as in progress.
        const legacy = ok(await call(cmd(ack)));
        verify(legacy, ack, replacement);
        await refuse(cmd(ack, selected), 'handoff_changed');
        assert.equal(ok(await linkedResult(legacy, 503, {})).status, 'retryable');
        for (const action of [ack, resolveCase]) await refuse(cmd(action, selected), 'handoff_changed');
        assert.deepEqual(ok(await call(cmd(ack, replacement))), { ...legacy, reused: true });
      });
    }
    await t.test('S3d.3: authorize and compare only the selected episode and its persisted sale', async () => {
      const contact_id = 'paired-contact';
      const [a, b, c] = ['paired-a', 'paired-b', 'paired-c'];
      const event = (conversation_id, event_id, type, data) => receive({ schema_version: 1, protocol_revision: '1.3',
        contact_id, conversation_id, event_id, type, data });
      const lead = async (episode, id) => ok(await event(episode, id, 'lead.qualified', { lead_id: id, revision: 1,
        phone: '+56934892775', rut: 'paired-rut', name: 'Paired fixture', title: id, requirement: 'Glass', crm_seller_id: seller2 })).crm_opportunity_id;
      const sale = await lead(a, 'paired-origin');
      const otherSale = await lead(c, 'paired-other');
      const open = async (episode, id, opportunityId) => {
        const opened = ok(await event(episode, id, 'handoff.created', { handoff_id: id, kind: 'commercial', area: 'sales',
          reason: 'human_requested', priority: 'alta', description: 'Paired fixture', crm_opportunity_id: opportunityId }));
        assert.deepEqual([opened.status, opened.crm_opportunity_id], ['associated', opportunityId]);
      };
      await open(a, 'case-a', sale);
      await open(b, 'case-b', sale);
      await open(c, 'case-c', otherSale);
      const row = findContact(await rowsFor(), contact_id);
      assert.deepEqual(row.handoffs, [[a, 'case-a', sale], [b, 'case-b', sale], [c, 'case-c', otherSale]]
        .map(([conversation_id, handoff_id, opportunity_id]) => ({ conversation_id, handoff_id, opportunity_id, state: 'notified' })));
      assert.deepEqual(row.contexts.map(r => [r.conversation_id, r.opportunity_id]), [[a, sale], [b, null], [c, otherSale]]);
      assert.equal(row.context, null);
      const state = (episode, opportunityId = sale) => `SELECT whatsapp_episode_handoff_state('${opportunityId}','${episode}');`;
      const cmd = (episode, expected, opportunityId = sale, type = 'resolved') =>
        `SELECT whatsapp_episode_handoff_command('${opportunityId}','${episode}','handoff.${type}',${expected === null ? 'NULL' : `'${expected}'`});`;
      const preflight = (handoff_id, state = 'notified') => ({ handoff: { handoff_id, state }, can_manage_handoff: true });
      const before = fullSnapshot();
      assert.deepEqual(ok(await call(state(a))), preflight('case-a'));
      assert.deepEqual(ok(await call(state(b))), preflight('case-b'));
      assert.deepEqual(ok(await call(state(b), 'authenticated', 3)), preflight('case-b'));
      assert.deepEqual(ok(await call(state(c, otherSale))), preflight('case-c'));
      for (const wrong of [state(b, otherSale), state(c), state('missing-episode')]) {
        assert.deepEqual(ok(await call(wrong)), { handoff: null, can_manage_handoff: false });
      }
      for (const [sql, fn] of [[state(b), 'whatsapp_episode_handoff_state'], [cmd(b, 'case-a'), 'whatsapp_episode_handoff_command']]) {
        for (const role of ['anon', 'service_role']) reject(await call(sql, role), `permission denied for function ${fn}`);
        for (const user of [1, 4, 5, 9]) reject(await call(sql, 'authenticated', user), 'forbidden');
      }
      reject(await call(cmd(b, 'case-b', otherSale)), 'no_open_handoff');
      reject(await call(cmd('missing-episode', 'case-a')), 'no_open_handoff');
      reject(await call(cmd(b, null)), 'invalid_command');
      for (const type of ['acknowledged', 'resolved']) {
        reject(await call(cmd(b, 'case-a', sale, type)), 'handoff_changed');
        // Model PostgREST GET: require the exact error before any write or row lock.
        const refused = await call(`SET TRANSACTION READ ONLY;
          DO $probe$
          BEGIN
            IF current_setting('transaction_read_only') <> 'on' THEN
              RAISE EXCEPTION USING ERRCODE = 'XX000', MESSAGE = 'expected a read-only transaction';
            END IF;
            PERFORM public.whatsapp_episode_handoff_command('${sale}','${b}','handoff.${type}','case-a');
            RAISE EXCEPTION USING ERRCODE = 'XX000', MESSAGE = 'stale handoff unexpectedly accepted';
          EXCEPTION WHEN SQLSTATE 'P0001' THEN
            IF SQLERRM <> 'handoff_changed' THEN RAISE; END IF;
          END $probe$;`, 'authenticated', 2, true);
        assert.deepEqual(refused, { code: 0, stdout: '', stderr: '' }, `read-only stale ${type}`);
      }
      for (const role of ['anon', 'authenticated', 'service_role']) {
        reject(await call(`SELECT public.whatsapp_episode_handoff_target('${sale}','${b}');`, role),
          'permission denied for function whatsapp_episode_handoff_target');
      }
      assert.equal(q(`SELECT count(*) FROM pg_proc p
        CROSS JOIN LATERAL aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a
        WHERE p.oid IN (
          'public.whatsapp_episode_handoff_target(uuid,text)'::regprocedure,
          'public.whatsapp_episode_handoff_state(uuid,text)'::regprocedure,
          'public.whatsapp_episode_handoff_command(uuid,text,text,text)'::regprocedure
        ) AND a.grantee = 0 AND a.privilege_type = 'EXECUTE'`), '0', 'no PUBLIC EXECUTE on the paired handoff functions');
      assert.deepEqual(fullSnapshot(), before, 'refusals preserve cases, lead links and outbox');
      assert.deepEqual(ok(await call(`SELECT whatsapp_chat_state('${sale}');`)).handoff, preflight('case-a').handoff);
      const prepared = ok(await call(cmd(b, 'case-b')));
      const payload = JSON.parse(prepared.body);
      assert.deepEqual(payload, { schema_version: 1, protocol_revision: '1.2', event_id: prepared.event_id,
        type: 'handoff.resolved', occurred_at: payload.occurred_at, data: { handoff_id: 'case-b', crm_seller_id: seller2 } });
      const staged = fullSnapshot();
      const newRows = staged.whatsapp_crm_outbox.filter(r => !before.whatsapp_crm_outbox.some(old => old.event_id === r.event_id));
      assert.equal(newRows.length, 1);
      assert.deepEqual([newRows[0].handoff_id, newRows[0].conversation_id, newRows[0].opportunity_id, newRows[0].status, newRows[0].body],
        ['case-b', b, sale, 'sending', prepared.body]);
      assert.deepEqual({ ...staged, whatsapp_crm_outbox: staged.whatsapp_crm_outbox.filter(r => r.event_id !== prepared.event_id) }, before);
      assert.equal(ok(await linkedResult(prepared, 200, { result: 'applied' })).status, 'applied');
      await open(b, 'case-b-replacement', sale);
      const replaced = fullSnapshot();
      assert.deepEqual(ok(await call(state(b))), preflight('case-b-replacement'));
      assert.deepEqual(findContact(await rowsFor(), contact_id).handoffs.map(r => [r.handoff_id, r.opportunity_id]),
        [['case-a', sale], ['case-b-replacement', sale], ['case-c', otherSale]]);
      reject(await call(cmd(b, 'case-b')), 'handoff_changed');
      assert.deepEqual(fullSnapshot(), replaced);
      assert.deepEqual(replaced.whatsapp_lead_links, before.whatsapp_lead_links);
      assert.deepEqual(replaced.whatsapp_handoffs.filter(r => ['case-a', 'case-c'].includes(r.external_handoff_id)),
        before.whatsapp_handoffs.filter(r => ['case-a', 'case-c'].includes(r.external_handoff_id)));
      // The explicitly paired same-episode case still uses the legacy scope.
      const same = ok(await call(cmd(c, 'case-c', otherSale), 'authenticated', 2, true));
      assert.deepEqual(JSON.parse(same.body).data, { handoff_id: 'case-c', crm_seller_id: seller2 });
      assert.deepEqual(fullSnapshot(), replaced);
    });
    // T2a: concurrent initial calls share one immutable intent and one server event.
    // Resolve the opportunity outside the client role: lead links remain private.
    const sendOp = execFileSync('psql', [...args, '-At', '-c', "SELECT opportunity_id FROM whatsapp_lead_links WHERE conversation_id='chat-cmd'"], opts).trim();
    const concurrentSQL = `SET LOCAL ROLE authenticated; SET LOCAL request.jwt.claim.sub='50000000-0000-4000-8000-000000000001'; SELECT public.whatsapp_message_send_prepare('${sendOp}'::uuid,'60000000-0000-4000-8000-000000000099','concurrent');`;
    const sendCalls = await Promise.all([1, 2, 3].map(() => run('psql', [...args, '-At', '-c', concurrentSQL], opts)));
    const intents = sendCalls.map(o => JSON.parse(o.stdout.split('\n').find(line => line.startsWith('{'))));
    assert.equal(new Set(intents.map(x => x.event_id)).size, 1, 'same client message ID creates one server event');
    assert.equal(new Set(intents.map(x => x.body)).size, 1, 'concurrent retries return exact serialized bytes');
    assert.equal(intents.filter(x => !x.reused).length, 1, 'only one initial preparation');
    assert.equal(execFileSync('psql', [...args, '-At', '-c', "SELECT count(*) FROM whatsapp_message_send_intents WHERE client_message_id='60000000-0000-4000-8000-000000000099'"], opts).trim(), '1');
    const event = (eid, lid = 'race-lead') => ({ schema_version: 1, event_id: eid, type: 'lead.qualified', conversation_id: 'race-chat', data: { lead_id: lid, revision: 1, phone: '+56988888888', name: 'Race', rut: 'race-rut', crm_seller_id: '10000000-0000-4000-8000-000000000001', title: 'Race', requirement: 'Glass' } });
    const query = e => `SET ROLE service_role; SELECT whatsapp_receive_event('${JSON.stringify(e)}'::jsonb,repeat(md5('${JSON.stringify(e)}'),2));`;
    const outputs = await Promise.all([event('race-1'), event('race-1'), event('race-2'), event('race-3')].map(e => run('psql', [...args, '-At', '-c', query(e)], opts)));
    const ids = outputs.map(o => JSON.parse(o.stdout.trim().split('\n').at(-1)).crm_opportunity_id);
    assert.equal(new Set(ids).size, 1, 'concurrent event IDs and duplicate deliveries reuse opportunity');
    const count = execFileSync('psql', [...args, '-At', '-c', "SELECT count(*) FROM oportunidades WHERE titulo='Race'"], opts).trim();
    assert.equal(count, '1');
    const lead12 = (revision, title, urgency) => ({ ...event(`correction-race-${revision}`, 'correction-race'), protocol_revision: '1.2', conversation_id: 'correction-race', data: { ...event('unused').data, lead_id: 'correction-race', phone: '+56988888889', revision, title, urgency } });
    const initial12 = JSON.parse(execFileSync('psql', [...args, '-At', '-c', query(lead12(1, 'Before', 'media'))], opts).trim().split('\n').at(-1));
    execFileSync('psql', [...args, '-c', `UPDATE oportunidades SET titulo='Human race',monto_estimado=987 WHERE id='${initial12.crm_opportunity_id}'`], opts);
    const corrections = await Promise.all([lead12(2, 'Second', 'urgente'), lead12(3, 'Third', 'alta')].map(e => run('psql', [...args, '-At', '-c', query(e)], opts)));
    const updated = corrections.map(o => JSON.parse(o.stdout.trim().split('\n').at(-1))).filter(o => o.status === 'updated').length;
    const raceState = JSON.parse(execFileSync('psql', [...args, '-At', '-c', `SELECT jsonb_build_object('title',titulo,'priority',prioridad,'amount',monto_estimado,'notifications',(SELECT count(*) FROM notificaciones WHERE link_url='/ventas/'||o.id::text)) FROM oportunidades o WHERE id='${initial12.crm_opportunity_id}'`], opts).trim());
    assert.deepEqual(raceState, { title: 'Human race', priority: 'alta', amount: 987, notifications: updated + 1 }, 'concurrent higher revisions preserve human edits, apply highest mapped value and notify only applied revisions');
    const handoff = eid => ({ schema_version: 1, event_id: eid, type: 'handoff.created', conversation_id: 'race-chat', data: { handoff_id: 'race-handoff', kind: 'complaint', description: 'Concurrent complaint' } });
    const cases = await Promise.all(['case-1', 'case-1', 'case-2', 'case-3'].map(eid => run('psql', [...args, '-At', '-c', query(handoff(eid))], opts)));
    assert.equal(new Set(cases.map(o => JSON.parse(o.stdout.trim().split('\n').at(-1)).crm_case_id)).size, 1);
    assert.equal(execFileSync('psql', [...args, '-At', '-c', "SELECT count(*) FROM postventa_casos WHERE descripcion='Concurrent complaint'"], opts).trim(), '1');
    const commercial = eid => ({ schema_version: 1, protocol_revision: '1.1', event_id: eid, type: 'handoff.created', conversation_id: 'race-chat', data: { handoff_id: 'race-commercial', kind: 'commercial', area: 'management', reason: 'race_requested', priority: 'alta', description: 'Concurrent commercial' } });
    const deliveries = await Promise.all(['commercial-1', 'commercial-1', 'commercial-2', 'commercial-3'].map(eid => run('psql', [...args, '-At', '-c', query(commercial(eid))], opts)));
    assert.equal(new Set(deliveries.map(o => o.stdout)).size, 3, 'same-event replay has exact original JSON');
    for (const o of deliveries) assert.equal(JSON.parse(o.stdout.trim().split('\n').at(-1)).routing_status, 'routed');
    const completion = "SET ROLE service_role; SELECT whatsapp_complete_handoff('race-commercial');";
    await Promise.all([1, 2, 3].map(() => run('psql', [...args, '-At', '-c', completion], opts)));
    assert.equal(execFileSync('psql', [...args, '-At', '-c', "SELECT count(*) FROM notificaciones WHERE mensaje='Derivación WhatsApp: race_requested'"], opts).trim(), '1', 'mapped management and current seller overlap is deduplicated');
    const ownership = (eid, type, version, seller = null) => ({ schema_version: 1, protocol_revision: '1.1', event_id: eid, type, conversation_id: 'race-ownership', data: type === 'ownership.taken' ? { version, crm_seller_id: seller, source: 'clickup' } : { version } });
    const same = await Promise.allSettled([ownership('take-equal', 'ownership.taken', 20), ownership('release-equal', 'ownership.released', 20)].map(e => run('psql', [...args, '-At', '-c', query(e)], opts)));
    assert.equal(same.filter(x => x.status === 'fulfilled').length, 1);
    assert.match(same.find(x => x.status === 'rejected').reason.stderr, /ERROR:  ownership_conflict/);
    const taken = ownership('take-higher', 'ownership.taken', 22, '10000000-0000-4000-8000-000000000001');
    const crossed = await Promise.all([taken, ownership('release-lower', 'ownership.released', 21)].map(e => run('psql', [...args, '-At', '-c', query(e)], opts)));
    const original = JSON.parse(crossed[0].stdout.trim().split('\n').at(-1));
    assert.deepEqual(original, { event_id: 'take-higher', ownership_version: 22, owner: 'human', crm_seller_id: taken.data.crm_seller_id, source: 'clickup' });
    const stale = JSON.parse(execFileSync('psql', [...args, '-At', '-c', query(ownership('query-current', 'ownership.released', 1))], opts).trim().split('\n').at(-1));
    assert.deepEqual({ ...stale, event_id: original.event_id }, original);
    execFileSync('psql', [...args, '-At', '-c', query(ownership('final-release', 'ownership.released', 23))], opts);
    const replay = JSON.parse(execFileSync('psql', [...args, '-At', '-c', query(taken)], opts).trim().split('\n').at(-1));
    assert.deepEqual(replay, original, 'original human result is immutable after later bot release');
    await t.test('existing-opportunity action: scoped candidate, atomic immutable link, retry and no duplicate on qualification', async () => {
      const migration = resolve('supabase/migrations/20261130100000_whatsapp_link_existing_opportunity.sql');
      execFileSync('psql', [...args, '-f', migration], opts);
      const customer = '75000000-0000-4000-8000-000000000099';
      const id = '92000000-0000-4000-8000-000000000099';
      const contact = 'existing-link-test';
      const episode = 'existing-link-episode';
      q(`INSERT INTO clientes(id,nombre,rut,telefono) VALUES ('${customer}','Manual customer','RUT-existing-link','+56966660099');
        INSERT INTO oportunidades(id,codigo,titulo,cliente_id,asignado_a,estado_pipeline,origen)
          VALUES ('${id}','OP-EXISTING','Existing sale','${customer}','${seller2}','nueva','Manual');
        INSERT INTO whatsapp_contacts(contact_id,phone,customer_id) VALUES ('${contact}','+56966660099','${customer}');
        INSERT INTO whatsapp_contact_conversations(conversation_id,contact_id) VALUES ('${episode}','${contact}');`);
      const candidates = `SELECT whatsapp_existing_opportunity_candidates('${contact}','${episode}');`;
      const link = (who = contact, where = episode) => `SELECT whatsapp_existing_opportunity_link('${who}','${where}','${id}');`;
      const initial = fullSnapshot();
      assert.deepEqual(ok(await call(candidates)), [{ opportunity_id: id, code: 'OP-EXISTING', title: 'Existing sale' }]);
      assert.deepEqual(ok(await call(candidates, 'authenticated', 1)), []);
      reject(await call(link(), 'authenticated', 1), 'forbidden');
      reject(await call(link(), 'anon'), 'permission denied for function whatsapp_existing_opportunity_link');
      reject(await call(link('another-test-contact')), 'contact_not_linked');
      reject(await call(link(contact, 'unknown-test-episode')), 'contact_not_linked');
      reject(await call(`SELECT whatsapp_existing_opportunity_link('${contact}','${episode}','${known.opportunity_id}');`), 'forbidden');
      const closed = await call(`UPDATE oportunidades SET estado_pipeline='entregada' WHERE id='${id}'; SET LOCAL ROLE authenticated; ${link()}`, 'postgres', 2, true);
      reject(closed, 'opportunity_exists');
      assert.deepEqual(fullSnapshot(), initial);
      const attempts = await Promise.all([call(link()), call(link())]);
      const successes = attempts.filter(result => result.code === 0);
      assert.equal(successes.length, 1);
      reject(attempts.find(result => result.code !== 0), 'opportunity_exists');
      const event = ok(successes[0]);
      assert.match(event.event_id, /^crm-[a-f0-9-]{36}$/);
      assert.deepEqual(JSON.parse(event.body).data, { contact_id: contact, crm_opportunity_id: id, crm_seller_id: seller2 });
      assert.equal(JSON.parse(event.body).type, 'contact.opportunity_linked');
      const withLink = fullSnapshot();
      assert.deepEqual(withLink.oportunidades, initial.oportunidades);
      assert.deepEqual(withLink.clientes, initial.clientes);
      assert.deepEqual(withLink.whatsapp_contacts, initial.whatsapp_contacts);
      assert.deepEqual(withLink.whatsapp_contact_conversations, initial.whatsapp_contact_conversations);
      assert.deepEqual(withLink.whatsapp_handoffs, initial.whatsapp_handoffs);
      assert.equal(withLink.whatsapp_lead_links.length, initial.whatsapp_lead_links.length + 1);
      assert.equal(withLink.whatsapp_crm_outbox.length, initial.whatsapp_crm_outbox.length + 1);
      assert.equal(withLink.whatsapp_crm_outbox.find(row => row.event_id === event.event_id).body, event.body);
      assert.equal(ok(await linkedResult(event, 503, { error: 'unavailable' })).status, 'retryable');
      const beforeRetry = fullSnapshot();
      reject(await call(notice(id), 'authenticated', 1), 'forbidden');
      assert.deepEqual(fullSnapshot(), beforeRetry);
      assert.deepEqual(ok(await call(notice(id))), { opportunity_id: id, event_id: event.event_id, body: event.body, reused: true });
      assert.equal(ok(await linkedResult(event, 200, { result: 'applied' })).status, 'applied');
      const linkedRow = ok(await call('SELECT whatsapp_conversations();')).find(row => row.opportunity_id === id);
      assert.deepEqual(linkedRow.opportunity_link.notice, { status: 'applied', http_status: 200, error_code: null, source: 'existing' });
      const qualification = { schema_version: 1, protocol_revision: '1.3', event_id: 'existing-link-qualification', type: 'lead.qualified',
        contact_id: contact, conversation_id: episode, data: { lead_id: 'existing-link-qualification', revision: 1,
          phone: '+56966660099', name: 'Bot name', title: 'Bot title', requirement: 'Glass', crm_seller_id: seller2, crm_opportunity_id: id } };
      assert.deepEqual(ok(await receive(qualification)), { event_id: qualification.event_id, crm_customer_id: customer, crm_opportunity_id: id, status: 'updated' });
      assert.equal(fullSnapshot().oportunidades.length, initial.oportunidades.length);
      assert.equal(q(`SELECT titulo FROM oportunidades WHERE id='${id}'`), 'Existing sale');
    });
    await t.test('existing-opportunity action: later sale prevents any re-dispatch of the older immutable notice', async () => {
      const customer = '75000000-0000-4000-8000-000000000098';
      const a = '92000000-0000-4000-8000-000000000098';
      const b = '92000000-0000-4000-8000-000000000097';
      q(`INSERT INTO clientes(id,nombre,rut,telefono) VALUES ('${customer}','Two sales','RUT-existing-two','+56966660098');
        INSERT INTO oportunidades(id,codigo,titulo,cliente_id,asignado_a,estado_pipeline,origen) VALUES
          ('${a}','OP-EXISTING-A','First sale','${customer}','${seller2}','nueva','Manual'),
          ('${b}','OP-EXISTING-B','Second sale','${customer}','${seller2}','nueva','Manual');
        INSERT INTO whatsapp_contacts(contact_id,phone,customer_id) VALUES ('existing-two','+56966660098','${customer}');
        INSERT INTO whatsapp_contact_conversations(conversation_id,contact_id) VALUES
          ('existing-first','existing-two'),('existing-second','existing-two');`);
      const link = (episode, id) => `SELECT whatsapp_existing_opportunity_link('existing-two','${episode}','${id}');`;
      const first = ok(await call(link('existing-first', a)));
      q(`UPDATE oportunidades SET estado_pipeline='entregada' WHERE id='${a}';`);
      const pending = fullSnapshot();
      reject(await call(link('existing-second', b)), 'command_in_progress');
      assert.deepEqual(fullSnapshot(), pending);
      assert.equal(ok(await linkedResult(first, 503, { error: 'unavailable' })).status, 'retryable');
      const second = ok(await call(link('existing-second', b)));
      assert.notEqual(first.event_id, second.event_id);
      const beforeRetry = fullSnapshot();
      const retired = beforeRetry.whatsapp_crm_outbox.find(row => row.event_id === first.event_id);
      assert.equal(retired.status, 'abandoned');
      assert.equal(retired.body, first.body);
      reject(await call(notice(a)), 'nothing_to_resend');
      assert.deepEqual(fullSnapshot(), beforeRetry);
    });
  } catch (error) {
    const log = join(scratch, 'postgres.log');
    if (existsSync(log)) console.error(readFileSync(log, 'utf8'));
    throw error;
  } finally {
    if (started) execFileSync('pg_ctl', ['-D', data, '-m', 'fast', '-w', 'stop'], opts);
    rmSync(scratch, { recursive: true, force: true });
  }
});
