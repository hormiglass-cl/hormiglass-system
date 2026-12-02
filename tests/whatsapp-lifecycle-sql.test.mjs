import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';

const migrations = 'supabase/migrations';
const seller = '10000000-0000-4000-8000-000000000001';
const actor = '90000000-0000-4000-8000-000000000001';
const customer = '20000000-0000-4000-8000-000000000001';
const opportunity = '30000000-0000-4000-8000-000000000001';
const low = '40000000-0000-4000-8000-000000000001';
const high = '40000000-0000-4000-8000-000000000002';
const baseline = readdirSync(migrations).filter(file => (
  /^202611(?:04|11|15|18|24|26|27|28|29|30).*_whatsapp_.*\.sql$/.test(file) && !file.endsWith('_message_signal.sql')
) || /^(20260916163212|20260928024734|202611111[234]0000)_/.test(file)).sort();
const lifecycle = readdirSync(migrations).filter(file => /^20261201.*whatsapp_lifecycle.*\.sql$/.test(file)).sort();
const seed = `
  INSERT INTO public.oportunidades(id,codigo,titulo,asignado_a,cliente_id) VALUES ('${opportunity}','linked','Linked', '${seller}','${customer}');
  INSERT INTO public.whatsapp_contacts(contact_id,phone,customer_id) VALUES ('contact','+56911111111','${customer}');
  INSERT INTO public.whatsapp_contact_conversations VALUES ('episode','contact');
  INSERT INTO public.whatsapp_lead_links(external_lead_id,conversation_id,phone,customer_id,opportunity_id,revision,bot_requirement,requirement_hash)
    VALUES ('crm-${opportunity}','episode','+56911111111','${customer}','${opportunity}',0,'{}',repeat('1',64));
  INSERT INTO public.cotizaciones(id,oportunidad_id,cliente_id,version) VALUES ('${low}','${opportunity}','${customer}',1),('${high}','${opportunity}','${customer}',2);`;

function localDatabase() {
  const scratch = mkdtempSync('/tmp/wa-lifecycle-');
  const data = join(scratch, 'data');
  const opts = { env: { PATH: process.env.PATH, HOME: scratch, LC_ALL: 'C' }, encoding: 'utf8', timeout: 15000 };
  const args = ['-XqAt', '-h', scratch, '-p', '5432', '-U', 'postgres', '-d', 'postgres', '-v', 'ON_ERROR_STOP=1', '-v', 'VERBOSITY=terse'];
  let started = false;
  return {
    start() {
      execFileSync('initdb', ['-D', data, '-U', 'postgres', '-A', 'trust', '--no-locale', '--encoding=UTF8'], opts);
      execFileSync('pg_ctl', ['-D', data, '-l', join(scratch, 'postgres.log'), '-o', `-k ${scratch} -c listen_addresses=''`, '-w', 'start'], opts);
      started = true;
      for (const file of ['tests/fixtures/whatsapp-events-schema.sql', 'tests/fixtures/whatsapp-lifecycle-schema.sql',
        ...baseline.map(file => join(migrations, file))]) this.file(file);
      this.sql(seed);
    },
    stop() {
      try {
        if (started) execFileSync('pg_ctl', ['-D', data, '-m', 'immediate', '-w', 'stop'], opts);
      } finally {
        rmSync(scratch, { recursive: true, force: true });
      }
    },
    file(file) { execFileSync('psql', [...args, '-f', file], opts); },
    async holdIntegrationLock(check) {
      const child = spawn('psql', args, { ...opts, stdio: ['pipe', 'pipe', 'pipe'] });
      const done = once(child, 'close');
      const deadline = setTimeout(() => child.kill(), 5000);
      try {
        const locked = once(child.stdout, 'data');
        child.stdin.write("BEGIN; SELECT pg_advisory_xact_lock(174931,1); SELECT 'locked';\n");
        await Promise.race([locked, done.then(() => { throw new Error('lock session closed early'); })]);
        // Confirm the previous statements completed before testing another session.
        child.stdin.write("SELECT 'confirmed';\n");
        let output = '';
        for await (const chunk of child.stdout) {
          output += chunk;
          if (output.includes('confirmed\n')) {
            check();
            child.stdin.end('ROLLBACK;\n');
            break;
          }
        }
        assert.match(output, /confirmed\n/);
        assert.deepEqual(await done, [0, null]);
      } finally {
        child.stdin.end();
        try { await done; } finally { clearTimeout(deadline); }
      }
    },
    raw(sql) {
      const rollback = sql.endsWith('ROLLBACK;');
      const commands = rollback ? ['-c', sql.slice(0, -9), '-c', 'ROLLBACK;'] : ['-c', sql];
      const { error, status, stdout, stderr } = spawnSync('psql', [...args, ...commands], opts);
      if (error) throw error;
      return { status, stdout, stderr };
    },
    sql(sql) {
      const result = this.raw(sql);
      assert.equal(result.status, 0, result.stderr);
      assert.equal(result.stderr, '');
      return result.stdout.trim();
    },
  };
}
const where = `WHERE id='${opportunity}'`;
const lose = `UPDATE public.oportunidades SET perdida_motivo='precio' ${where};`;
const direct = `UPDATE public.oportunidades SET perdida_motivo=NULL ${where};`;
const withRole = (role, sql) => `SET ROLE ${role}; SET request.jwt.claim.sub='${actor}'; ${sql}`;
const service = sql => withRole('service_role', sql);
const auth = sql => withRole('authenticated', sql);
const denied = message => ({ status: 1, stdout: '', stderr: `ERROR:  ${message}\n` });
const activate = `DO $$ BEGIN IF to_regclass('public.whatsapp_lifecycle_config') IS NOT NULL THEN
  UPDATE public.whatsapp_lifecycle_config SET enabled=true; END IF; END $$;`;
const head = `SELECT public.whatsapp_lifecycle_head('${opportunity}');`;
const jsonCall = (name, args) => `SELECT public.whatsapp_lifecycle_${name}(${args});`;
const reopen = (contact = 'contact', assigned = seller, authId = actor) =>
  jsonCall('reopen_prechecked', `'${authId}','${opportunity}','${contact}','${assigned}'`);
const lead = (eventId, leadId, revision = 1, named, protocol = '1.3') => {
  const envelope = { schema_version: 1, protocol_revision: protocol, event_id: eventId, type: 'lead.qualified', conversation_id: 'episode',
    ...(protocol === '1.3' ? { contact_id: 'contact' } : {}), data: { lead_id: leadId, revision, crm_seller_id: seller,
      phone: '+56911111111', name: 'Synthetic', title: 'Lead', requirement: 'Quote', ...(named ? { crm_opportunity_id: named } : {}) } };
  return `SELECT public.whatsapp_receive_event('${JSON.stringify(envelope)}',encode(sha256(convert_to('${JSON.stringify(envelope)}','UTF8')),'hex'));`;
};
const quote = (id, status) => `UPDATE public.cotizaciones SET estado='${status}' WHERE id='${id}';`;
const admin = '90000000-0000-4000-8000-000000000003';
const otherActor = '90000000-0000-4000-8000-000000000004';

test('WhatsApp lifecycle: local Unix socket only, real prerequisite migrations', async t => {
  const db = localDatabase();
  try {
    db.start();
    const legacy = db.raw(auth(`BEGIN; ${lose} ${direct} SELECT perdida_at IS NULL FROM public.oportunidades ${where}; ROLLBACK;`));
    assert.deepEqual(legacy, { status: 0, stdout: 't\n', stderr: '' });
    const legacyMessage = `SELECT public.whatsapp_receive_event('{"schema_version":1,"protocol_revision":"1.2","type":"message.new","event_id":"legacy-message","conversation_id":"unrelated","data":{"message_id":"test-message","direction":"inbound","sender":"customer","text":"hello","sent_at":"2026-12-01T12:00:00Z"}}',repeat('1',64))-'crm_message_id';`;
    const unlinked = '30000000-0000-4000-8000-000000000002';
    const unlinkedFlow = auth(`BEGIN; ${lose.replace(opportunity, unlinked)} ${direct.replace(opportunity, unlinked)}
      SELECT perdida_at IS NULL FROM public.oportunidades WHERE id='${unlinked}'; ROLLBACK;`);
    db.sql(`INSERT INTO public.oportunidades(id,codigo,titulo) VALUES ('${unlinked}','unlinked','Unrelated');`);
    const baseMessage = db.raw(service(`BEGIN; ${legacyMessage} ROLLBACK;`));
    const baseUnlinked = db.raw(unlinkedFlow);
    for (const file of lifecycle) db.file(join(migrations, file));
    await t.test('default off is differential with base for direct reopen', () => {
      assert.deepEqual(db.raw(auth(`BEGIN; ${lose} ${direct} SELECT perdida_at IS NULL FROM public.oportunidades ${where}; ROLLBACK;`)), legacy);
    });
    db.sql(activate);
    await t.test('PRESERVE: unrelated legacy messages and unlinked reopen are identical', () => {
      assert.deepEqual(db.raw(service(`BEGIN; ${legacyMessage} ROLLBACK;`)), baseMessage);
      assert.deepEqual(db.raw(unlinkedFlow), baseUnlinked);
    });
    const readHead = () => JSON.parse(db.sql(service(head)));
    const call = (name, args) => JSON.parse(db.sql(service(jsonCall(name, args))));
    const claim = item => call('claim', `'${item.opportunity_id}','${item.event_id}'`);
    const settle = (lease, status, result) => call('result', `'${lease.event_id}','${lease.claim_token}',${status},'${JSON.stringify(result)}'`);
    await t.test('service lifecycle RPCs cannot be called by a browser; even service cannot change flags/bytes directly', () => {
      assert.deepEqual(db.raw(auth(head)), denied('permission denied for function whatsapp_lifecycle_head'));
      assert.deepEqual(db.raw(service('UPDATE public.whatsapp_lifecycle_config SET enabled=false;')), denied('permission denied for table whatsapp_lifecycle_config'));
      assert.deepEqual(db.raw(service("UPDATE public.whatsapp_lifecycle_outbox SET body='{}';")), denied('permission denied for table whatsapp_lifecycle_outbox'));
      assert.deepEqual(db.raw(auth(`SET whatsapp.reopen_prechecked='on';`)), { status: 0, stdout: '', stderr: '' });
      assert.equal(readHead(), null);
    });
    await t.test('contention rolls back linked row changes rather than waiting after taking a row lock', async () => {
      await db.holdIntegrationLock(() => {
        for (const [statement, relation, field] of [[lose, 'oportunidades', 'perdida_at'], [quote(high, 'enviada'), 'cotizaciones', "nullif(estado,'borrador')"]]) {
          assert.deepEqual(db.raw(auth(`SET lock_timeout='500ms'; ${statement}`)), denied('whatsapp_lifecycle_retry'));
          assert.equal(db.sql(`SELECT ${field} IS NULL FROM public.${relation} WHERE id='${relation === 'cotizaciones' ? high : opportunity}';`), 't');
          assert.equal(readHead(), null);
        }
      });
    });
    await t.test('S1: vigente is recomputed, lookup/rejection/no-op are silent, linked quote rolls back atomically', () => {
      db.sql(auth(`BEGIN; ${quote(high, 'enviada')} ROLLBACK;`));
      assert.equal(readHead(), null);
      assert.deepEqual(JSON.parse(db.sql(service(`SELECT public.whatsapp_open_quotes('contact');`))).quotes.map(row => row.status), ['borrador', 'borrador']);
      assert.equal(readHead(), null);
      db.sql(auth(`${quote(high, 'enviada')}${quote(low, 'enviada')}${quote(high, 'enviada')}${quote(high, 'rechazada')}`));
      const item = readHead();
      assert.deepEqual(Object.keys(JSON.parse(item.body)).sort(), ['data','event_id','occurred_at','protocol_revision','schema_version','type']);
      assert.match(JSON.parse(item.body).occurred_at, /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/);
      assert.deepEqual(JSON.parse(item.body).data, { contact_id: 'contact', crm_opportunity_id: opportunity,
        crm_seller_id: seller, crm_quote_id: high, opportunity_version: 1 });
      const canonicalNotice = 'crm-60000000-0000-4000-8000-000000000001';
      db.sql(`INSERT INTO public.whatsapp_crm_outbox(event_id,type,contact_id,opportunity_id,actor_id,crm_seller_id,base_version,body)
        VALUES('${canonicalNotice}','contact.opportunity_linked','contact','${opportunity}','${seller}','${seller}',0,'{}');`);
      assert.equal(readHead().link_confirmed, false);
      assert.equal(JSON.parse(db.sql(service(jsonCall('head', '')))), null);
      assert.equal(claim(item), null);
      assert.equal(JSON.parse(db.sql(service(`SELECT public.whatsapp_chat_command_result('${canonicalNotice}',200,'{"result":"applied"}',1);`))).status, 'applied');
      assert.equal(readHead().link_confirmed, true);
      const lease = claim(item);
      assert.equal(settle(lease, 200, { result: 'applied' }).status, 'delivered');
      assert.equal(readHead(), null);
      db.sql(auth(`${quote(high, 'enviada')}`));
      const repeated = claim(readHead());
      assert.equal(JSON.parse(repeated.body).data.opportunity_version, 2);
      assert.equal(settle(repeated, 200, { result: 'ignored_stale' }).status, 'delivered');
      assert.equal(readHead(), null);
    });
    await t.test('S3/S5: direct linked write refuses reopening, retaining lost state', () => {
      db.sql(auth(lose));
      assert.deepEqual(db.raw(auth(`SET whatsapp.reopen_prechecked='on'; ${direct}`)), denied('whatsapp_reopen_precheck_required'));
      assert.equal(db.sql(`SELECT perdida_motivo FROM public.oportunidades ${where};`), 'precio');
    });
    await t.test('S2/S4: one lost record for a CRM-first sale, next version, nested contact', () => {
      db.sql(auth(`UPDATE public.oportunidades SET perdida_motivo='competencia' ${where};`));
      const record = readHead();
      const body = JSON.parse(record.body);
      assert.equal(body.event_id, record.event_id);
      assert.equal(body.protocol_revision, '1.3');
      assert.equal(body.type, 'opportunity.closed');
      assert.deepEqual(body.data, { contact_id: 'contact', crm_opportunity_id: opportunity, crm_seller_id: seller, outcome: 'lost', opportunity_version: 3 });
      const lease = claim(record);
      assert.equal(settle(lease, 503, { error: 'opportunity_version_gap', expected_opportunity_version: 1 }).status, 'pending');
      const prior = claim(readHead());
      assert.equal(JSON.parse(prior.body).data.opportunity_version, 1);
      assert.equal(settle(prior, 200, { result: 'duplicate' }).status, 'delivered');
      assert.equal(settle(claim(readHead()), 200, { result: 'ignored_stale' }).status, 'delivered');
      assert.equal(readHead().body, record.body);
      assert.equal(settle(claim(readHead()), 200, { result: 'applied' }).status, 'delivered');
      assert.equal(readHead(), null);
    });
    await t.test('S3/S5: only the trusted seam can reopen; rejects wrong actor/contact/seller before saving', () => {
      for (const [statement, error] of [[auth(reopen()), 'permission denied for function whatsapp_lifecycle_reopen_prechecked'],
        [service(reopen('wrong')), 'contact_mismatch'], [service(reopen('contact', seller, otherActor)), 'forbidden'],
        [service(reopen('contact', otherActor)), 'invalid_seller']]) {
        assert.deepEqual(db.raw(statement), denied(error));
        assert.equal(db.sql(`SELECT perdida_at IS NOT NULL FROM public.oportunidades ${where};`), 't');
        assert.equal(readHead(), null);
      }
      const context = service(`BEGIN READ ONLY; ${jsonCall('reopen_context', `'${actor}','${opportunity}'`)} ROLLBACK;`);
      assert.deepEqual(JSON.parse(db.sql(context)), { contact_id: 'contact', crm_opportunity_id: opportunity, crm_seller_id: seller });
      assert.equal(readHead(), null);
      db.sql(service(reopen()));
      const item = readHead();
      const body = JSON.parse(item.body);
      assert.equal(body.type, 'opportunity.reopened');
      assert.deepEqual(body.data, { contact_id: 'contact', crm_opportunity_id: opportunity, crm_seller_id: seller, opportunity_version: 4 });
      assert.equal(db.sql(`SELECT perdida_at IS NULL FROM public.oportunidades ${where};`), 't');
      assert.equal(db.sql('SELECT (SELECT count(*) FROM public.whatsapp_contact_ownership)||\':\'||(SELECT count(*) FROM public.notificaciones);'), '0:0');
    });
    await t.test('S4/S6: blocked head fences later events; audited recovery retains the original bytes', () => {
      const item = readHead();
      const lease = claim(item);
      assert.equal(claim(item), null);
      const rejection = settle(lease, 422, { error: 'invalid_seller' });
      assert.equal(rejection.status, 'blocked');
      db.sql(auth(`UPDATE public.oportunidades SET estado_pipeline='entregada' ${where};`));
      assert.equal(readHead().event_id, item.event_id);
      assert.equal(claim(item), null);
      const recover = (who, blocked = rejection) => jsonCall('recover_prechecked',
        `'${who}','${item.event_id}','${blocked.blocked_attempt_id}','Conflict legitimately cleared'`);
      assert.deepEqual(db.raw(service(recover(actor))), denied('forbidden'));
      db.sql(service(recover(admin)));
      const retry = claim(readHead());
      assert.equal(retry.body, item.body);
      assert.equal(retry.event_id, item.event_id);
      assert.notEqual(retry.claim_token, lease.claim_token);
      assert.deepEqual(db.raw(service(jsonCall('result', `'${lease.event_id}','${lease.claim_token}',200,'{"result":"applied"}'`))), denied('stale_claim'));
      const newerRejection = settle(retry, 409, { error: 'identity_conflict' });
      assert.equal(newerRejection.status, 'blocked');
      const audit = () => db.sql("SELECT coalesce(jsonb_agg(to_jsonb(r) ORDER BY authorized_at),'[]') FROM public.whatsapp_lifecycle_recovery r;");
      const before = { row: readHead(), audit: audit() };
      assert.deepEqual(db.raw(service(recover(admin))), denied('stale_recovery'));
      assert.deepEqual({ row: readHead(), audit: audit() }, before);
      assert.equal(claim(readHead()), null);
      db.sql(service(recover(admin, newerRejection)));
      const fresh = claim(readHead());
      assert.equal(fresh.body, item.body);
      assert.equal(settle(fresh, 200, { result: 'applied' }).status, 'delivered');
      assert.deepEqual(JSON.parse(audit()).map(({ actor_id, error_code }) => [actor_id, error_code]), [
        ['10000000-0000-4000-8000-000000000003', 'invalid_seller'],
        ['10000000-0000-4000-8000-000000000003', 'identity_conflict'],
      ]);
      const closure = JSON.parse(readHead().body);
      assert.equal(closure.data.outcome, 'won');
      assert.equal(closure.data.opportunity_version, 5);
      assert.equal(settle(claim(readHead()), 409, { error: 'opportunity_version_conflict' }).status, 'blocked');
      assert.equal(claim(readHead()), null);
    });
    await t.test('S2: explicit CRM-first ID cannot be reused; a new lead keeps the original history', () => {
      assert.deepEqual(db.raw(service(lead('wrong-target','new-named',1,opportunity))), denied('opportunity_closed'));
      assert.equal(db.sql('SELECT count(*) FROM public.whatsapp_event_inbox;'), '0');
      const { crm_opportunity_id: newId, status } = JSON.parse(db.sql(service(lead('new-lead','new-lead'))));
      assert.equal(status, 'created');
      assert.notEqual(newId, opportunity);
      const newWhere = `WHERE id='${newId}'`;
      db.sql(auth(lose.replace(where, newWhere)));
      assert.deepEqual(db.raw(service(lead('new-correction','new-lead',2,undefined,'1.2'))), denied('opportunity_closed'));
      assert.deepEqual(db.raw(service(lead('correction-13','new-lead',2,newId))), denied('opportunity_closed'));
      assert.equal(JSON.parse(db.sql(service(lead('new-lead','new-lead')))).status, 'duplicate');
      assert.deepEqual(db.raw(service(lead('new-lead','new-lead',2))), denied('event_conflict'));
      assert.equal(db.sql('SELECT string_agg(external_lead_id||\':\'||revision,\',\' ORDER BY revision) FROM public.whatsapp_lead_links;'), `crm-${opportunity}:0,new-lead:1`);
      assert.equal(db.sql('SELECT count(*) FROM public.whatsapp_event_inbox;'), '1');
    });
    await t.test('S4/S6: an unrecognized bot 503 fences the stream instead of retrying it as availability', () => {
      const id = db.sql("SELECT opportunity_id FROM public.whatsapp_lead_links WHERE external_lead_id='new-lead';");
      const head = JSON.parse(db.sql(service(jsonCall('head', `'${id}'`))));
      const row = settle(claim(head), 503, { error: 'invalid_response' });
      assert.equal(row.status, 'blocked');
      assert.equal(row.http_status, 503);
      assert.equal(row.error_code, 'invalid_response');
      assert.equal(claim(head), null);
    });
    await t.test('S3: a competing active opportunity blocks reopen; a closed replacement does not consume the original link', () => {
      const newId = db.sql("SELECT opportunity_id FROM public.whatsapp_lead_links WHERE external_lead_id='new-lead';");
      const original = '30000000-0000-4000-8000-000000000003';
      const open = '30000000-0000-4000-8000-000000000004';
      db.sql(`INSERT INTO public.oportunidades(id,codigo,titulo,asignado_a,cliente_id,perdida_motivo) VALUES
        ('${original}','retired','Retired','${seller}','${customer}','precio'),('${open}','competitor','Open','${seller}','${customer}',NULL);
        INSERT INTO public.whatsapp_contact_conversations VALUES ('replacement-episode','contact');
        INSERT INTO public.whatsapp_lead_links(external_lead_id,conversation_id,phone,customer_id,opportunity_id,revision,bot_requirement,requirement_hash,superseded) VALUES
        ('retired','episode','+56911111111','${customer}','${original}',1,'{}',repeat('1',64),true),
        ('competitor','replacement-episode','+56911111111','${customer}','${open}',1,'{}',repeat('1',64),false);`);
      const rpc = reopen().replace(opportunity, original);
      assert.deepEqual(db.raw(service(rpc)), denied('identity_conflict'));
      assert.equal(db.sql(`SELECT perdida_at IS NOT NULL FROM public.oportunidades WHERE id='${original}';`), 't');
      assert.equal(JSON.parse(db.sql(service(head.replace(opportunity, original)))), null);
      db.sql(auth(lose.replace(opportunity, open)));
      db.sql(service(rpc));
      assert.equal(db.sql(`SELECT opportunity_id FROM public.whatsapp_lead_links WHERE conversation_id='episode' AND NOT superseded;`), original);
      assert.equal(db.sql(`SELECT superseded FROM public.whatsapp_lead_links WHERE opportunity_id='${newId}';`), 't');
      const originalHead = JSON.parse(db.sql(service(head.replace(opportunity, original))));
      const first = call('claim', `'${original}','${originalHead.event_id}'`);
      // Expire only the test lease, as if the original worker crashed before settling.
      db.sql(`UPDATE public.whatsapp_lifecycle_outbox SET lease_until=clock_timestamp()-interval '1 second' WHERE event_id='${first.event_id}';`);
      const second = call('claim', `'${original}','${originalHead.event_id}'`);
      assert.equal(second.body, first.body);
      assert.notEqual(second.claim_token, first.claim_token);
      const blocked = settle(second, 422, { error: 'invalid_seller' });
      assert.equal(blocked.status, 'blocked');
      const recover = jsonCall('recover_prechecked', `'${admin}','${first.event_id}','${blocked.blocked_attempt_id}','Original mapping restored'`);
      db.sql(`UPDATE public.oportunidades SET asignado_a='10000000-0000-4000-8000-000000000004' WHERE id='${original}';`);
      assert.deepEqual(db.raw(service(recover)), denied('invalid_seller'));
      db.sql(`UPDATE public.oportunidades SET asignado_a='${seller}' WHERE id='${original}';`);
      db.sql(service(recover));
      const retry = call('claim', `'${original}','${originalHead.event_id}'`);
      assert.equal(retry.body, first.body);
      assert.equal(settle(retry, 422, { error: 'not_reopenable' }).status, 'blocked');
      assert.equal(JSON.parse(db.sql(service(head.replace(opportunity, original)))).error_code, 'not_reopenable');
      assert.deepEqual(db.raw(service(recover)), denied('reconciliation_required'));
      assert.equal(call('claim', `'${original}','${originalHead.event_id}'`), null);
    });
    await t.test('S2/S4: activation seeds opportunity.closed v1 for pre-existing confirmed 1.3 closed sales only', () => {
      db.sql('UPDATE public.whatsapp_lifecycle_config SET enabled=false WHERE singleton;');
      const preLost = '30000000-0000-4000-8000-000000000011';
      const preWon = '30000000-0000-4000-8000-000000000012';
      const preRejected = '30000000-0000-4000-8000-000000000013';
      db.sql(`
        INSERT INTO public.oportunidades(id,codigo,titulo,asignado_a,cliente_id,perdida_motivo)
          VALUES ('${preLost}','pre-lost','Pre Lost','${seller}','${customer}','competencia'),
                 ('${preRejected}','pre-rejected','Pre Rejected','${seller}','${customer}','precio');
        INSERT INTO public.oportunidades(id,codigo,titulo,asignado_a,cliente_id,estado_pipeline)
          VALUES ('${preWon}','pre-won','Pre Won','${seller}','${customer}','entregada');
        INSERT INTO public.whatsapp_contact_conversations VALUES ('ep-pre-lost','contact'),('ep-pre-won','contact'),('ep-pre-rej','contact');
        INSERT INTO public.whatsapp_lead_links(external_lead_id,conversation_id,phone,customer_id,opportunity_id,revision,bot_requirement,requirement_hash) VALUES
          ('lead-pre-lost','ep-pre-lost','+56911111111','${customer}','${preLost}',1,'{}',repeat('1',64)),
          ('crm-${preWon}','ep-pre-won','+56911111111','${customer}','${preWon}',0,'{}',repeat('1',64)),
          ('crm-${preRejected}','ep-pre-rej','+56911111111','${customer}','${preRejected}',0,'{}',repeat('1',64));
        INSERT INTO public.whatsapp_crm_outbox(event_id,type,contact_id,opportunity_id,actor_id,crm_seller_id,base_version,body,status) VALUES
          ('crm-00000000-0000-4000-8000-000000000012','contact.opportunity_linked','contact','${preWon}','${seller}','${seller}',0,'{}','applied'),
          ('crm-00000000-0000-4000-8000-000000000013','contact.opportunity_linked','contact','${preRejected}','${seller}','${seller}',0,'{}','rejected');
      `);
      assert.deepEqual(db.raw(service('SELECT public.whatsapp_lifecycle_activate();')), denied('permission denied for function whatsapp_lifecycle_activate'));
      assert.equal(db.sql('SELECT public.whatsapp_lifecycle_activate();'), '2');
      assert.equal(db.sql('SELECT public.whatsapp_lifecycle_activate();'), '0');
      assert.equal(JSON.parse(db.sql(service(head.replace(opportunity, preRejected)))), null);
      const lostHead = JSON.parse(db.sql(service(head.replace(opportunity, preLost))));
      const wonHead = JSON.parse(db.sql(service(head.replace(opportunity, preWon))));
      assert.deepEqual([JSON.parse(lostHead.body).data.opportunity_version, JSON.parse(lostHead.body).data.outcome], [1, 'lost']);
      assert.deepEqual([JSON.parse(wonHead.body).data.opportunity_version, JSON.parse(wonHead.body).data.outcome], [1, 'won']);
      assert.equal(settle(call('claim', `'${preLost}','${lostHead.event_id}'`), 200, { result: 'applied' }).status, 'delivered');
      assert.equal(settle(call('claim', `'${preWon}','${wonHead.event_id}'`), 200, { result: 'applied' }).status, 'delivered');
      db.sql(auth(`UPDATE public.oportunidades SET estado_pipeline='prod_finalizado' WHERE id='${preWon}';`));
      assert.equal(JSON.parse(db.sql(service(head.replace(opportunity, preWon)))), null);
    });

    await t.test('S2/S4: activation is atomic, idempotent and owner-only; unlinked closed sales are skipped', () => {
      const id = n => `31000000-0000-4000-8000-0000000000${n}`;
      const noLink = id(21), unsettled = id(22), lostWon = id(23), okLost = id(24), later = id(25);
      db.sql('UPDATE public.whatsapp_lifecycle_config SET enabled=false WHERE singleton;');
      db.sql(`INSERT INTO public.oportunidades(id,codigo,titulo,asignado_a,cliente_id,perdida_motivo) VALUES ('${noLink}','nl','NL','${seller}','${customer}','precio');`);
      assert.equal(db.sql(`SELECT public.whatsapp_lifecycle_activate();`), '0'); // 1: unlinked closed excluded
      db.sql('UPDATE public.whatsapp_lifecycle_config SET enabled=false WHERE singleton;');
      // 2: unsettled link notice aborts atomically
      db.sql(`INSERT INTO public.oportunidades(id,codigo,titulo,asignado_a,cliente_id,perdida_motivo) VALUES ('${unsettled}','un','UN','${seller}','${customer}','precio'),('${okLost}','ok','OK','${seller}','${customer}','precio');
        INSERT INTO public.whatsapp_contact_conversations VALUES ('ep-un','contact'),('ep-ok','contact');
        INSERT INTO public.whatsapp_lead_links(external_lead_id,conversation_id,phone,customer_id,opportunity_id,revision,bot_requirement,requirement_hash) VALUES
          ('crm-${unsettled}','ep-un','+56911111111','${customer}','${unsettled}',0,'{}',repeat('1',64)),
          ('lead-ok','ep-ok','+56911111111','${customer}','${okLost}',1,'{}',repeat('1',64));
        INSERT INTO public.whatsapp_crm_outbox(event_id,type,contact_id,opportunity_id,actor_id,crm_seller_id,base_version,body,status)
          VALUES ('crm-00000000-0000-4000-8000-0000000000aa','contact.opportunity_linked','contact','${unsettled}','${seller}','${seller}',0,'{}','retryable');`);
      const before = db.sql('SELECT count(*) FROM public.whatsapp_lifecycle_stream;');
      const r = db.raw('SELECT public.whatsapp_lifecycle_activate();');
      assert.equal(r.status, 1); assert.match(r.stderr, /unsettled_link_notice/);
      assert.equal(db.sql('SELECT count(*) FROM public.whatsapp_lifecycle_stream;'), before);
      assert.equal(db.sql('SELECT enabled FROM public.whatsapp_lifecycle_config;'), 'f');
      db.sql(`UPDATE public.whatsapp_crm_outbox SET status='applied' WHERE opportunity_id='${unsettled}';`);
      // 3: a delivered sale seeds won and cannot later be marked lost
      db.sql(`INSERT INTO public.oportunidades(id,codigo,titulo,asignado_a,cliente_id,estado_pipeline) VALUES ('${lostWon}','lw','LW','${seller}','${customer}','entregada');
        INSERT INTO public.whatsapp_contact_conversations VALUES ('ep-lw','contact');
        INSERT INTO public.whatsapp_lead_links(external_lead_id,conversation_id,phone,customer_id,opportunity_id,revision,bot_requirement,requirement_hash) VALUES ('lead-lw','ep-lw','+56911111111','${customer}','${lostWon}',1,'{}',repeat('1',64));`);
      const lw = db.raw(`UPDATE public.oportunidades SET perdida_motivo='precio' WHERE id='${lostWon}';`);
      assert.equal(lw.status, 1); // a delivered sale cannot be marked lost, so won is the only outcome
      // 4: activate seeds, re-run is 0, later close increments only once and rerun is 0
      const seeded = db.sql('SELECT public.whatsapp_lifecycle_activate();');
      assert.equal(seeded, '3');
      assert.equal(db.sql('SELECT public.whatsapp_lifecycle_activate();'), '0');
      assert.equal(db.sql("SELECT count(*) FROM public.whatsapp_lifecycle_outbox WHERE type='opportunity.closed' AND opportunity_id='" + okLost + "';"), '1');
      assert.equal(db.sql(`SELECT outcome FROM public.whatsapp_lifecycle_stream WHERE opportunity_id='${lostWon}';`), 'won');
      db.sql(`INSERT INTO public.oportunidades(id,codigo,titulo,asignado_a,cliente_id) VALUES ('${later}','lt','LT','${seller}','${customer}');
        INSERT INTO public.whatsapp_contact_conversations VALUES ('ep-lt','contact');
        INSERT INTO public.whatsapp_lead_links(external_lead_id,conversation_id,phone,customer_id,opportunity_id,revision,bot_requirement,requirement_hash) VALUES ('lead-lt','ep-lt','+56911111111','${customer}','${later}',1,'{}',repeat('1',64));`);
      db.sql(auth(`UPDATE public.oportunidades SET perdida_motivo='precio' WHERE id='${later}';`));
      assert.equal(db.sql("SELECT count(*) FROM public.whatsapp_lifecycle_outbox WHERE type='opportunity.closed' AND opportunity_id='" + later + "';"), '1');
      assert.equal(db.sql('SELECT public.whatsapp_lifecycle_activate();'), '0'); // already has stream
      // 5: privileges
      for (const role of ['anon', 'authenticated', 'service_role', 'public'])
        assert.equal(db.sql(`SELECT has_function_privilege('${role}','public.whatsapp_lifecycle_activate()','EXECUTE');`), 'f', role);
      for (const role of ['anon', 'authenticated'])
        assert.equal(db.raw(`SET ROLE ${role}; SELECT public.whatsapp_lifecycle_activate();`).status, 1);
    });
  } finally {
    db.stop();
  }
});
