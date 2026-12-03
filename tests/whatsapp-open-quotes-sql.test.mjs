import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';

const migrations = 'supabase/migrations';
const dependencies = ['events_receiver', 'events_v1_1', 'events_v1_2', 'lead_panel', 'chat_commands',
  'opportunity_messages', 'message_send_prepare', 'conversations_list', 'handoffs_1_2d',
  'conversation_identity', 'handoff_closure', 'contacts_1_3', 'contact_chat_commands', 'contact_opportunity_link'];

test('service RPC: disposable database, no remote connections', async t => {
  const scratch = mkdtempSync(join(tmpdir(), 'w-'));
  const data = join(scratch, 'data');
  // The socket directory is fresh, short and private; no TCP and no ambient PG settings.
  const opts = { env: { PATH: process.env.PATH, HOME: scratch, LC_ALL: 'C' }, encoding: 'utf8', timeout: 15000 };
  const host = ['-h', scratch, '-p', '5432', '-U', 'postgres', '-d', 'postgres'];
  const args = ['-XqAt', ...host, '-v', 'ON_ERROR_STOP=1', '-v', 'VERBOSITY=terse'];
  let started = false;
  try {
    execFileSync('initdb', ['-D', data, '-U', 'postgres', '-A', 'trust', '--no-locale', '--encoding=UTF8'], opts);
    execFileSync('pg_ctl', ['-D', data, '-l', join(scratch, 'postgres.log'), '-o', `-k ${scratch} -c listen_addresses=''`, '-w', 'start'], opts);
    started = true;
    const files = readdirSync(migrations);
    const base = dependencies.map(name => join(migrations, files.find(file => file.endsWith(`_whatsapp_${name}.sql`))));
    const feature = files.filter(file => /_whatsapp_(?:open_quotes(?:_customer_v1|_lead_only|_open_sales|_sent_only)?|client_contact_association)\.sql$/.test(file)).sort().map(file => join(migrations, file));
    execFileSync('psql', [...args, '-f', 'tests/fixtures/whatsapp-events-schema.sql', '-c',
      'ALTER TABLE public.oportunidades ADD COLUMN perdida_at timestamptz;'], opts);
    // Base migrations reuse names in pg_temp; each runs in its own session.
    for (const file of [...base,
      'tests/fixtures/whatsapp-open-quotes.sql', ...feature]) execFileSync('psql', [...args, '-f', file], opts);
    const tables = ['clientes', 'oportunidades', 'cotizaciones', 'whatsapp_contacts', 'whatsapp_contact_conversations',
      'whatsapp_lead_links', 'whatsapp_contact_ownership', 'whatsapp_event_inbox', 'whatsapp_crm_outbox',
      'cotizacion_items', 'catalogo_productos', 'whatsapp_customer_quote_labels'];
    const snapshot = () => execFileSync('psql', [...args, '-c', tables.map(table =>
      `SELECT coalesce(jsonb_agg(to_jsonb(r) ORDER BY to_jsonb(r)), '[]'::jsonb) FROM public.${table} r;`).join(' ')], opts);
    const before = snapshot();
    function call(id, role = 'service_role', rpc = 'whatsapp_open_quotes') {
      const { error, status, stdout, stderr } = spawnSync('psql', [...args,
        '-c', `BEGIN READ ONLY; SET LOCAL ROLE ${role};`,
        '-c', `SELECT public.${rpc}('${id}');`, '-c', 'COMMIT;'], opts);
      if (error) throw error;
      assert.equal(snapshot(), before, 'quote, customer, identity and integration rows are unchanged');
      return { status, stdout, stderr };
    }
    function expect(id, result) {
      const { status, stdout, stderr } = call(id);
      assert.equal(stderr, '');
      assert.equal(status, 0);
      assert.deepEqual(JSON.parse(stdout), result);
    }
    const quotes = [
      { quote_ref: '847bea8a-fad7-4e44-a19e-7007a106965f', label: 'Cotización COT-0042', status: 'enviada' },
      { quote_ref: '30000000-0000-4000-8000-000000000001', label: 'Cotización COT-0043', status: 'enviada' },
    ];
    await t.test('S1/S2: exact projection includes manual Ventas and excludes closed and other-customer quotes', () => {
      for (const id of ['wa-prod-contact-30', 'episode-only']) expect(id, { quotes });
    });
    await t.test('S2: legacy quote number is replaced by its UUID without losing quotes or mutating stored rows', () => {
      const [legacy, versioned] = quotes;
      const { status, stdout, stderr } = spawnSync('psql', [...args, '-c', 'BEGIN;', '-c',
        `UPDATE public.cotizaciones SET numero_cotizacion = 'COT-0042 / presupuesto $999 / quote.pdf' WHERE id = '${legacy.quote_ref}';
         UPDATE public.cotizaciones SET numero_cotizacion = 'COT-2026-1234-v2147483647' WHERE id = '${versioned.quote_ref}';`,
        '-c', 'SET LOCAL ROLE service_role;',
        '-c', "SELECT public.whatsapp_open_quotes('wa-prod-contact-30');", '-c', 'ROLLBACK;'], opts);
      assert.equal(snapshot(), before, 'the synthetic fixture changes were rolled back; stored rows are unchanged');
      assert.equal(stderr, '');
      assert.equal(status, 0);
      const actual = JSON.parse(stdout);
      assert.deepEqual(actual, { quotes: [
        { ...legacy, label: `Cotización ${legacy.quote_ref}` },
        { ...versioned, label: 'Cotización COT-2026-1234-v2147483647' },
      ] });
      assert.equal(new Set(actual.quotes.map(row => row.label)).size, quotes.length);
    });
    await t.test('S1/S4: linked customer with no open quotes returns an empty array', () => expect('empty', { quotes: [] }));
    await t.test('S1/S4: no name or phone inference and no unregistered alias resolution', () => {
      for (const id of ['missing', 'unlinked', 'legacy-unmapped']) expect(id, { error: 'customer_not_linked' });
    });
    await t.test('S3: conflicting registered links, including historical or reassigned sales, disclose nothing', () => {
      for (const id of ['conflict', 'conflict-episodes', 'conflict-opportunity']) expect(id, { error: 'ambiguous_customer' });
    });
    await t.test('a draft quote is never listed to the bot', () => {
      const { status, stdout, stderr } = spawnSync('psql', [...args, '-c', 'BEGIN;', '-c',
        `UPDATE cotizaciones SET estado='borrador' WHERE id='${quotes[1].quote_ref}';`,
        '-c', 'SET LOCAL ROLE service_role;', '-c', "SELECT public.whatsapp_open_quotes('wa-prod-contact-30');", '-c', 'ROLLBACK;'], opts);
      assert.equal(snapshot(), before);
      assert.equal(stderr, '');
      assert.equal(status, 0);
      assert.deepEqual(JSON.parse(stdout), { quotes: [quotes[0]] });
    });
    await t.test('a quote of a lost sale or a sale past the commercial stages is no longer listed', () => {
      const sale = '20000000-0000-4000-8000-000000000001';
      const read = update => {
        const { status, stdout, stderr } = spawnSync('psql', [...args, '-c', 'BEGIN;', '-c', update,
          '-c', 'SET LOCAL ROLE service_role;', '-c', "SELECT public.whatsapp_open_quotes('wa-prod-contact-30');", '-c', 'ROLLBACK;'], opts);
        assert.equal(snapshot(), before);
        assert.equal(stderr, '');
        assert.equal(status, 0);
        return JSON.parse(stdout).quotes.map(row => row.quote_ref);
      };
      const [manual, ofSale] = quotes.map(row => row.quote_ref);
      for (const stage of ['nueva', 'pagada', 'programada']) assert.deepEqual(read(`UPDATE oportunidades SET estado_pipeline='${stage}' WHERE id='${sale}'`), [manual, ofSale]);
      for (const stage of ['entregada', 'prod_fabricacion', 'rev_stock', 'prod_finalizado']) assert.deepEqual(read(`UPDATE oportunidades SET estado_pipeline='${stage}' WHERE id='${sale}'`), [manual]);
      assert.deepEqual(read(`UPDATE oportunidades SET perdida_at=now() WHERE id='${sale}'`), [manual]);
    });
    await t.test('a contact the CRM associated by phone stays customer_not_linked for the bot', () => {
      for (const rpc of ['whatsapp_open_quotes', 'whatsapp_open_quotes_customer_v1']) {
        const { status, stdout, stderr } = spawnSync('psql', [...args, '-c', 'BEGIN;', '-c',
          `INSERT INTO clientes (id,nombre,rut,telefono) VALUES ('10000000-0000-4000-8000-000000000009','Phone only','P','+56 9 7777 6666');
           INSERT INTO cotizaciones (id,numero_cotizacion,cliente_id,estado) VALUES ('30000000-0000-4000-8000-000000000009','COT-0099','10000000-0000-4000-8000-000000000009','enviada');
           INSERT INTO whatsapp_contacts (contact_id,phone) VALUES ('phone-associated','+56977776666');`,
          '-c', "SELECT customer_source FROM whatsapp_contacts WHERE contact_id='phone-associated';",
          '-c', 'SET LOCAL ROLE service_role;', '-c', `SELECT public.${rpc}('phone-associated');`, '-c', 'ROLLBACK;'], opts);
        assert.equal(snapshot(), before);
        assert.equal(stderr, '');
        assert.equal(status, 0);
        assert.deepEqual(stdout.trim().split('\n'), ['phone', '{"error": "customer_not_linked"}']);
      }
    });
    const customerRpc = 'whatsapp_open_quotes_customer_v1';
    const readCustomer = (sql, id = 'wa-prod-contact-30') => {
      const prefix = sql ? ['-c', sql] : [];
      const { status, stdout, stderr } = spawnSync('psql', [...args, '-c', 'BEGIN;', ...prefix,
        '-c', 'SET LOCAL ROLE service_role;', '-c', `SELECT public.${customerRpc}('${id}');`, '-c', 'ROLLBACK;'], opts);
      assert.equal(snapshot(), before);
      assert.equal(stderr, '');
      assert.equal(status, 0);
      return JSON.parse(stdout);
    };
    const labels = (first, second) => ({ quotes: quotes.map((row, index) => ({ ...row, label: index ? second : first })) });
    const approvals = (first, second) => `INSERT INTO public.whatsapp_customer_quote_labels VALUES
      ('40000000-0000-4000-8000-000000000001', '${first}'), ('40000000-0000-4000-8000-000000000002', '${second}');`;
    await t.test('customer_v1: approved labels only, exact projection and same registered identity', () => {
      assert.deepEqual(readCustomer(), labels(null, null));
      const seed = approvals('Pastelones', 'Instalación de pastelones');
      assert.deepEqual(readCustomer(seed), labels('Pastelones', 'Instalación de pastelones'));
      assert.deepEqual(readCustomer(seed, 'episode-only'), labels('Pastelones', 'Instalación de pastelones'));
      for (const id of ['conflict', 'conflict-episodes', 'conflict-opportunity']) assert.deepEqual(readCustomer(seed, id), { error: 'ambiguous_customer' });
      assert.deepEqual(readCustomer(seed, 'missing'), { error: 'customer_not_linked' });
      assert.deepEqual(readCustomer(seed, 'empty'), { quotes: [] });
    });
    await t.test('customer_v1: dates only distinguish repeated safe descriptions; unknown items fail closed', () => {
      const seed = approvals('Pastelones', 'Pastelones');
      assert.deepEqual(readCustomer(seed), labels('Pastelones · 27/11/2026', 'Pastelones · 27/11/2026'));
      assert.deepEqual(readCustomer(`${seed}
        UPDATE public.cotizaciones SET created_at='2026-11-28 02:30:00+00' WHERE id='${quotes[1].quote_ref}';`),
      labels('Pastelones · 27/11/2026', 'Pastelones · 27/11/2026'));
      assert.deepEqual(readCustomer(`${seed}
        UPDATE public.cotizaciones SET created_at='2026-11-28 12:00:00+00' WHERE id='${quotes[1].quote_ref}';`),
      labels('Pastelones · 27/11/2026', 'Pastelones · 28/11/2026'));
      assert.deepEqual(readCustomer(`${seed}
        INSERT INTO public.cotizacion_items VALUES ('${quotes[1].quote_ref}', NULL, 'Private text');`), labels('Pastelones', null));
    });
    await t.test('S1: anonymous, authenticated and default PUBLIC grants cannot invoke either RPC', () => {
      execFileSync('psql', [...args, '-c', 'CREATE ROLE unrelated_client;'], opts);
      for (const [role, statement] of [
        ['anon', 'SELECT * FROM public.whatsapp_customer_quote_labels;'],
        ['authenticated', 'SELECT * FROM public.whatsapp_customer_quote_labels;'],
        ['service_role', "INSERT INTO public.whatsapp_customer_quote_labels VALUES ('40000000-0000-4000-8000-000000000001', 'Pastelones');"],
      ]) {
        const { status, stdout, stderr } = spawnSync('psql', [...args, '-c', `BEGIN; SET LOCAL ROLE ${role};`, '-c', statement], opts);
        assert.deepEqual({ status, stdout, stderr }, { status: 1, stdout: '', stderr: 'ERROR:  permission denied for table whatsapp_customer_quote_labels\n' });
        assert.equal(snapshot(), before);
      }
      for (const rpc of ['whatsapp_open_quotes', customerRpc]) {
        for (const role of ['anon', 'authenticated', 'unrelated_client']) assert.deepEqual(call('wa-prod-contact-30', role, rpc),
          { status: 1, stdout: '', stderr: `ERROR:  permission denied for function ${rpc}\n` });
      }
    });
  } finally {
    if (started) execFileSync('pg_ctl', ['-D', data, '-m', 'immediate', '-w', 'stop'], opts);
    rmSync(scratch, { recursive: true, force: true });
  }
});
