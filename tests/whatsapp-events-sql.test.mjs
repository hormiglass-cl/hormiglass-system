import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, readFileSync, existsSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { execFileSync, execFile } from 'node:child_process';
import { promisify } from 'node:util';
const run = promisify(execFile);
test('S4/S5/S6/S7: service RPC transactions, grants, identities and concurrent deliveries', async t => {
  const scratch = mkdtempSync('/tmp/wa-pg-');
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
    const call = async (sql, role = 'authenticated', user = 2, rollback = false) => {
      const auth = `SET LOCAL ROLE ${role}; SET LOCAL request.jwt.claim.sub='73100000-0000-4000-8000-00000000000${user}';`;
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
  } catch (error) {
    const log = join(scratch, 'postgres.log');
    if (existsSync(log)) console.error(readFileSync(log, 'utf8'));
    throw error;
  } finally {
    if (started) execFileSync('pg_ctl', ['-D', data, '-m', 'fast', '-w', 'stop'], opts);
    rmSync(scratch, { recursive: true, force: true });
  }
});
