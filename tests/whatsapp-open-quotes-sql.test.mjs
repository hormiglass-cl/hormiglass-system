import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';

const migrations = 'supabase/migrations';
const dependencies = ['events_receiver', 'events_v1_1', 'events_v1_2', 'lead_panel', 'chat_commands',
  'opportunity_messages', 'message_send_prepare', 'conversations_list', 'handoffs_1_2d',
  'conversation_identity', 'handoff_closure', 'contacts_1_3', 'contact_chat_commands', 'contact_opportunity_link'];

test('service RPC: disposable database, no remote connections', async t => {
  const scratch = mkdtempSync('/tmp/waq-');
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
    const feature = files.filter(file => file.endsWith('_whatsapp_open_quotes.sql')).sort().map(file => join(migrations, file));
    execFileSync('psql', [...args, '-f', 'tests/fixtures/whatsapp-events-schema.sql', '-c',
      'ALTER TABLE public.oportunidades ADD COLUMN perdida_at timestamptz;'], opts);
    // Base migrations reuse names in pg_temp; each runs in its own session.
    for (const file of [...base,
      'tests/fixtures/whatsapp-open-quotes.sql', ...feature]) execFileSync('psql', [...args, '-f', file], opts);
    const tables = ['clientes', 'oportunidades', 'cotizaciones', 'whatsapp_contacts', 'whatsapp_contact_conversations',
      'whatsapp_lead_links', 'whatsapp_contact_ownership', 'whatsapp_event_inbox', 'whatsapp_crm_outbox'];
    const snapshot = () => execFileSync('psql', [...args, '-c', tables.map(table =>
      `SELECT coalesce(jsonb_agg(to_jsonb(r) ORDER BY to_jsonb(r)), '[]'::jsonb) FROM public.${table} r;`).join(' ')], opts);
    const before = snapshot();
    function call(id, role = 'service_role') {
      const { error, status, stdout, stderr } = spawnSync('psql', [...args,
        '-c', `BEGIN READ ONLY; SET LOCAL ROLE ${role};`,
        '-c', `SELECT public.whatsapp_open_quotes('${id}');`, '-c', 'COMMIT;'], opts);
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
      { quote_ref: '30000000-0000-4000-8000-000000000001', label: 'Cotización COT-0043', status: 'borrador' },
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
    await t.test('S1: anonymous, authenticated and default PUBLIC grants cannot invoke the RPC', () => {
      execFileSync('psql', [...args, '-c', 'CREATE ROLE unrelated_client;'], opts);
      for (const role of ['anon', 'authenticated', 'unrelated_client']) assert.deepEqual(call('wa-prod-contact-30', role),
        { status: 1, stdout: '', stderr: 'ERROR:  permission denied for function whatsapp_open_quotes\n' });
    });
  } finally {
    if (started) execFileSync('pg_ctl', ['-D', data, '-m', 'immediate', '-w', 'stop'], opts);
    rmSync(scratch, { recursive: true, force: true });
  }
});
