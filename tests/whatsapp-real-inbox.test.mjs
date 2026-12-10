import assert from 'node:assert/strict';
import { after, describe, test } from 'node:test';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { expect } from '@playwright/test';
import { chromium } from 'playwright';
import { isolatedFrameCss } from './whatsapp-visual.mjs';

const require = createRequire(import.meta.url);
const root = path.resolve(import.meta.dirname, '..');
let disposeInbox;
after(async () => { await disposeInbox?.(); });

// Bundle just the inbox and use the same shell budget as the demo harness. No Next dev server or auth.
async function serveInbox() {
  const scratch = await mkdtemp(path.join(tmpdir(), 'whatsapp-real-inbox-'));
  let server, browser;
  disposeInbox = async () => {
    try { await browser?.close(); }
    finally {
      if (server?.listening) await new Promise(resolve => server.close(resolve));
      await rm(scratch, { recursive: true, force: true });
    }
  };
  const loader = path.join(scratch, 'loader.cjs');
  await writeFile(loader, `const ts = require(${JSON.stringify(require.resolve('typescript'))});
module.exports = function(source) { return ts.transpileModule(source, { compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 } }).outputText; };`);
  const cssLoader = path.join(scratch, 'css.cjs');
  await writeFile(cssLoader, `module.exports = function(source) {
  const context = Object.create(this);
  Object.defineProperties(context, {
    currentTraceSpan: {value: require(${JSON.stringify(require.resolve('next/dist/trace'))}).trace('isolated-inbox-css')},
    getOptions: {value: () => ({esModule:false, modules:{localIdentName:'inbox__[local]', getLocalIdent:(_, __, name) => 'inbox__' + name}, postcss:async () => ({postcss:require(${JSON.stringify(require.resolve('postcss'))})})})}
  });
  return require(${JSON.stringify(require.resolve('next/dist/build/webpack/loaders/css-loader/src/index.js'))}).default.call(context, source);
};`);
  const styleLoader = path.join(scratch, 'style.cjs');
  await writeFile(styleLoader, `module.exports = function() {}; module.exports.pitch = function(request) { return 'const css = require(' + JSON.stringify('!!' + request) + '); const style = document.createElement("style"); style.textContent = css.toString(); document.head.appendChild(style); module.exports = css.locals;'; };`);
  const entry = path.join(root, 'tests/fixtures/whatsapp-real-inbox-entry.tsx');
  const { webpack } = require('next/dist/compiled/webpack/webpack');
  const compiler = webpack({ mode: 'development', devtool: false, entry,
    output: { path: scratch, filename: 'inbox.js' },
    resolve: { extensions: ['.tsx', '.ts', '.js'], modules: [path.join(root, 'node_modules')], alias: {
      [path.join(root, 'lib/supabase/client')]: entry,
      [path.join(root, 'lib/context/AuthContext')]: entry,
    } },
    module: { rules: [
      { test: /\.module\.css$/, use: [styleLoader, cssLoader] },
      { test: /\.tsx?$/, include: [path.join(root, 'components'), path.join(root, 'lib'), path.dirname(entry)], use: loader },
    ] },
    plugins: [new webpack.DefinePlugin({ 'process.env': JSON.stringify({ NODE_ENV: 'development' }) })],
    optimization: { minimize: false }, cache: false,
  });
  await new Promise((resolve, reject) => compiler.run((error, stats) => compiler.close(() => {
    if (error || stats.hasErrors()) reject(error ?? new Error(stats.toString({ all: false, errors: true })));
    else resolve();
  })));
  const postcss = require('postcss');
  const tailwind = require('@tailwindcss/postcss');
  const globals = path.join(root, 'app/globals.css');
  const source = (await readFile(globals, 'utf8')).replace('@import "tailwindcss";', '@import "tailwindcss" source(none);\n@source "../components/whatsapp";\n@source "../components/ui";');
  const { css } = await postcss([tailwind()]).process(source, { from: globals });
  const bundle = await readFile(path.join(scratch, 'inbox.js'));
  const assets = new Map([
    ['/', ['text/html', '<!doctype html><html lang="es"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><link rel="icon" href="data:,"><link rel="stylesheet" href="/inbox.css"></head><body><main id="inbox"></main><script src="/inbox.js"></script></body></html>']],
    ['/inbox.js', ['text/javascript', bundle]],
    ['/inbox.css', ['text/css', css.replace(/@font-face\s*\{[^}]*\}/g, '') + isolatedFrameCss]],
  ]);
  server = createServer((req, res) => {
    const asset = assets.get(req.url);
    res.writeHead(asset ? 200 : 404, { 'Content-Type': `${asset?.[0] ?? 'text/plain'}; charset=utf-8` });
    res.end(asset?.[1] ?? 'Not found');
  });
  await new Promise((resolve, reject) => server.once('error', reject).listen(0, '127.0.0.1', resolve));
  const origin = `http://127.0.0.1:${server.address().port}`;
  browser = await chromium.launch({ headless: true });
  return async (test, viewport, hash = '', expectedHttpErrors = []) => {
    const context = await browser.newContext({ viewport, serviceWorkers: 'block' });
    const posts = [], unexpected = [], errors = [];
    test.after(async () => {
      await context.close();
      assert.deepEqual(unexpected, [], 'No non-fixture network requests');
      assert.deepEqual(errors, [], 'No frontend errors');
    });
    await context.route('**/*', async route => {
      const req = route.request();
      const url = new URL(req.url());
      if (url.origin === origin && req.method() === 'GET' && assets.has(url.pathname)) return route.continue();
      if (url.origin === origin && req.method() === 'POST' && ['/api/integrations/whatsapp/chat', '/api/integrations/whatsapp/messages'].includes(url.pathname)) {
        const body = req.postDataJSON();
        posts.push([url.pathname, body]);
        if (url.pathname.endsWith('/chat') && body.contact_id) await page.evaluate(action => {
          const taken = action === 'take';
          Object.assign(window.inboxFixture.contactChat, { owner: taken ? 'human' : 'bot',
            holder_name: taken ? 'Vendedora de prueba' : null, can_take: !taken, can_release: taken });
        }, body.action);
        return route.fulfill({ json: url.pathname.endsWith('/chat') ? { status: 'applied' } : { result: 'sent', message_id: 'fixture-sent' } });
      }
      unexpected.push(`${req.method()} ${req.url()}`);
      return route.abort();
    });
    const page = await context.newPage();
    page.on('pageerror', error => errors.push(error.message));
    page.on('console', message => {
      if (message.type() !== 'error') return;
      const expected = expectedHttpErrors.find(({ text, pathname }) => message.text() === text && new URL(message.location().url, origin).pathname === pathname);
      if (!expected) errors.push(message.text());
    });
    await page.goto(`${origin}/${hash}`);
    const list = page.getByRole('region', { name: 'Chats', exact: true });
    const row = name => list.getByRole('button', { name: new RegExp(name) });
    const chat = name => page.getByRole('region', { name: `Chat de WhatsApp · ${name}`, exact: true });
    const card = page.getByRole('region', { name: 'Ficha del cliente', exact: true });
    const toggle = name => chat(name).getByRole('button', { name: 'Ficha del cliente', exact: true });
    return { page, posts, list, row, chat, card, toggle };
  };
}

// Share the bundle and browser; each test still gets a fresh browser context.
let inbox;
const openInbox = () => inbox ??= serveInbox();

const ana = 'Ana Ejemplo', bruno = 'Bruno Ejemplo';
const check = expect.configure({ timeout: 2000 });
const groupedName = 'Contacto agrupado';
async function showContacts(page) {
  await page.evaluate(() => {
    const fixture = window.inboxFixture;
    const cases = ['uno', 'dos'].map((id, index) => ({ ...fixture.conversations[index],
      conversation_id: `group-${id}`, opportunity_id: `sale-${id}`, code: `OP-${index + 1}`, title: `Venta ${id}`,
      handoff: { handoff_id: `case-${id}`, state: 'notified' },
      opportunity_link: { can_create: false, notice: { status: 'retryable', http_status: 503, error_code: 'unavailable' } },
    }));
    const contact = (contact_id, contact_name, state, stage, extra = {}) => ({ kind: 'contact', contact_id, contact_name, state, stage,
      progress: 30, phone: null, owner: 'bot', holder_name: null, last_message: null, last_inbound_at: null,
      episode_ids: [], contexts: [], context: null, handoffs: [], opportunity_link: { can_create: false }, ...extra });
    fixture.contactRows = [
      contact('group', 'Contacto agrupado', 'ready_to_quote', 'line_items', { contexts: cases, episode_ids: cases.map(row => row.conversation_id),
        handoffs: cases.map(({ conversation_id, opportunity_id, handoff }) => ({ conversation_id, opportunity_id, ...handoff })) }),
      contact('upsert', 'Solo ficha', 'idle', 'future_stage'),
    ];
    fixture.contactHistory.group = [
      { kind: 'message', conversation_id: 'group-uno', message_id: 'first-message', direction: 'inbound', sender: 'customer', text: 'Primer mensaje', sent_at: '2026-11-18T10:00:00Z' },
      { kind: 'closed_lead', conversation_id: 'group-uno', lead_id: 'won', title: 'Venta cerrada', requirement: 'Radier', outcome: 'won', closed_at: '2026-11-18T11:00:00Z' },
      { kind: 'closed_lead', conversation_id: 'group-dos', lead_id: 'lost', title: 'Venta desistida', requirement: 'Hormigón', outcome: 'lost', closed_at: '2026-11-18T12:00:00Z' },
      { kind: 'message', conversation_id: 'group-dos', message_id: 'second-message', direction: 'inbound', sender: 'customer', text: 'Segundo mensaje', sent_at: '2026-11-18T13:00:00Z' },
    ];
    window.dispatchEvent(new Event('focus'));
  });
}

test('real inbox parity with isolated RPCs and transport', { timeout: 30000 }, async t => {
  const open = await openInbox();
  await t.test('preserves list search, ownership filters, RPC order and existing chat behavior', async t => {
    const { page, posts, list, row, chat } = await open(t, { width: 1440, height: 900 });
    await check(row(ana)).toContainText('Asistente: ¿En qué te ayudo?');
    await check(row(bruno)).toContainText('Sin mensajes todavía');
    const results = list.getByRole('listitem');
    await check(results).toHaveCount(2);
    await check(results.first()).toContainText(ana);
    await check(results.last()).toContainText(bruno);
    const filters = list.getByRole('group', { name: 'Filtrar chats' });
    await check(filters.getByRole('button')).toHaveText(['Todas', 'Con el asistente', 'Con vendedor']);
    await filters.getByRole('button', { name: 'Con vendedor' }).click();
    await check(results).toHaveCount(1);
    await check(results.first()).toContainText(bruno);
    assert.deepEqual(posts, []);
    const search = list.getByRole('searchbox', { name: 'Buscar conversaciones' });
    await search.fill(' OP-101 ');
    await check(list.getByText('Sin resultados')).toBeVisible();
    await filters.getByRole('button', { name: 'Con el asistente' }).click();
    await check(results).toHaveCount(1);
    await check(results.first()).toContainText(ana);
    await search.fill('+56 9 0000');
    await check(row(ana)).toBeVisible();
    await search.fill('proyecto norte');
    await check(row(ana)).toBeVisible();
    await search.fill('ana ejemplo');
    await check(row(ana)).toBeVisible();
    await page.evaluate(() => { window.inboxFixture.failList = true; window.dispatchEvent(new Event('focus')); });
    await check(list.getByRole('alert')).toHaveText('No se pudieron cargar las conversaciones.');
    await check(results).toHaveCount(1);
    await check(row(ana)).toBeVisible();
    await page.evaluate(() => { window.inboxFixture.failList = false; window.dispatchEvent(new Event('focus')); });
    await check(list.getByRole('alert')).toHaveCount(0);
    await row(ana).click();
    const thread = chat(ana);
    await check(thread.getByRole('region', { name: 'Atención del chat' })).toHaveText('Atención del chatAhora: Asistente (bot)');
    await check(thread.getByRole('button', { name: 'Tomar chat' })).toHaveCount(0);
    await check(thread.getByRole('list', { name: 'Historial de WhatsApp' })).toContainText('Mensaje de Ana Ejemplo');
    const composer = thread.getByRole('textbox', { name: 'Mensaje de WhatsApp' });
    const send = thread.getByRole('button', { name: 'Enviar', exact: true });
    await check(composer).toBeEnabled();
    await check(send).toBeDisabled();
    assert.deepEqual(posts, []);
    await composer.fill('Mensaje aislado');
    await send.click();
    await check(thread.getByText('Mensaje aislado', { exact: true })).toBeVisible();
    await check(composer).toHaveValue('');
    const [message] = posts;
    assert.deepEqual(message, ['/api/integrations/whatsapp/messages', { opportunity_id: 'test-1', client_message_id: message[1].client_message_id, text: 'Mensaje aislado' }]);
    assert.match(message[1].client_message_id, /^[\da-f-]{36}$/i);
    await search.fill('');
    await filters.getByRole('button', { name: 'Todas' }).click();
    await row(bruno).click();
    const attention = chat(bruno).getByRole('region', { name: 'Atención del chat' });
    await check(attention).toContainText('Ahora: Atendido por Eva Ejemplo');
    await attention.getByRole('button', { name: 'Liberar chat' }).click();
    await check(attention.getByRole('status')).toHaveText('El asistente confirmó el cambio.');
    assert.deepEqual(posts, [message, ['/api/integrations/whatsapp/chat', { opportunity_id: 'test-2', action: 'release' }]]);
    await list.getByRole('button', { name: 'Ver demo' }).click();
    assert.equal(await page.evaluate(() => window.inboxFixture.demoOpened), true);
  });
  await t.test('shows actual identity, status and allowed data in the wide card, without demo controls', async t => {
    const { page, posts, list, row, chat, card, toggle } = await open(t, { width: 1440, height: 900 });
    await row(ana).click();
    const header = chat(ana).locator('header');
    await check(header.getByRole('heading', { name: ana })).toBeVisible();
    await check(header).toContainText('+56 9 0000 0101');
    await check(header).toContainText('OP-101');
    await check(card).toBeVisible();
    await check(toggle(ana)).toHaveAttribute('aria-expanded', 'true');
    await check(card).toContainText(ana);
    await check(card).toContainText('+56 9 0000 0101');
    await check(card).toContainText('OP-101');
    await check(card).toContainText('Proyecto Norte');
    await check(chat(ana).locator('header + section[aria-label="Atención del chat"]')).toBeVisible();
    const [left, center, right] = await Promise.all([list.boundingBox(), chat(ana).boundingBox(), card.boundingBox()]);
    assert.ok(left.x + left.width <= center.x && center.x + center.width <= right.x, 'three panes sit side by side');
    const close = card.getByRole('button', { name: 'Cerrar ficha del cliente' });
    await close.focus();
    await page.keyboard.press('Enter');
    await check(card).toBeHidden();
    await check(toggle(ana)).toBeFocused();
    await check(toggle(ana)).toHaveAttribute('aria-expanded', 'false');
    await check(list).toBeVisible();
    await page.keyboard.press('Enter');
    await check(card).toBeVisible();
    await row(bruno).click();
    await check(card).toContainText(bruno);
    await check(card).toContainText('OP-202');
    await check(card).not.toContainText('+56 9 0000 0101');
    await check(card).not.toContainText('Teléfono');
    await check(row(bruno)).toContainText('Atiende Eva Ejemplo');
    // Changing the sidebar budget at the same desktop viewport must change the pane mode.
    await page.locator('#inbox').evaluate(node => { node.style.marginLeft = '350px'; });
    await check(list).toBeHidden();
    await check(card).toBeVisible();
    await check(page.getByText(/no leíd|esperando vendedor|hace \d+ min|míos|cerrada|adjuntar|enviar ficha técnica/i)).toHaveCount(0);
    assert.deepEqual(posts, []);
  });
  await t.test('targets the selected opportunity and its linked quote tab', async t => {
    const { page, row, card, posts } = await open(t, { width: 1440, height: 900 });
    const opportunity = card.getByRole('link', { name: 'Abrir oportunidad', exact: true });
    const quote = card.getByRole('link', { name: 'Cotizar', exact: true });
    for (const [name, id] of [[ana, 'test-1'], [bruno, 'test-2']]) {
      await row(name).click();
      await check(opportunity).toHaveAttribute('href', `/ventas?oportunidad=${id}`);
      await check(quote).toHaveAttribute('href', `/ventas?oportunidad=${id}&tab=cotizaciones`);
    }
    // Observe the browser's navigation without standing up or simulating the Ventas page.
    await page.route('**/ventas?**', route => route.fulfill({ status: 204 }));
    for (const [link, href] of [[opportunity, '/ventas?oportunidad=test-2'], [quote, '/ventas?oportunidad=test-2&tab=cotizaciones']]) {
      const [request] = await Promise.all([
        page.waitForRequest(req => req.isNavigationRequest() && new URL(req.url()).pathname === '/ventas'),
        link.click(),
      ]);
      assert.equal(request.method(), 'GET');
      assert.equal(request.url(), new URL(href, page.url()).href);
    }
    assert.deepEqual(posts, []);
  });
  await t.test('shows captured RPC values without exposing pending corrections', async t => {
    const { page, row, card, posts } = await open(t, { width: 1440, height: 900 });
    await row(ana).click();
    const captured = card.getByRole('region', { name: 'El asistente capturó' });
    await check(captured.getByRole('definition')).toHaveText(['Radier para bodega', 'Suministro de hormigón', 'No', 'Revisar acceso por portón lateral']);
    await check(card.getByText('Fecha deseada')).toHaveCount(0);
    await check(card.getByText(/corrección|título anterior/i)).toHaveCount(0);
    await check(card.getByRole('button')).toHaveCount(1);
    await check(card.getByRole('button', { name: 'Cerrar ficha del cliente' })).toBeVisible();
    assert.deepEqual(await page.evaluate(() => window.inboxFixture.leadReads), ['test-1']);
    assert.deepEqual(posts, []);
  });
  await t.test('clears captured data immediately and ignores a late reply for the previous row', async t => {
    const { page, row, card, posts } = await open(t, { width: 1440, height: 900 });
    await row(ana).click();
    await check(card.getByText('Radier para bodega', { exact: true })).toBeVisible();
    await page.evaluate(() => {
      window.inboxFixture.holdLead = 'test-2';
      window.inboxFixture.leadPanels['test-2'] = { data: { record: { requirement: 'Respuesta anterior de Bruno' } }, error: null };
    });
    await row(bruno).click();
    await check(card.getByRole('status')).toHaveText('Cargando datos capturados…');
    await check(card.getByText('Radier para bodega', { exact: true })).toHaveCount(0);
    await check.poll(() => page.evaluate(() => typeof window.inboxFixture.releaseLead)).toBe('function');
    await row(ana).click();
    await check(card.getByText('Radier para bodega', { exact: true })).toBeVisible();
    await page.evaluate(async () => {
      const fixture = window.inboxFixture;
      fixture.holdLead = null;
      delete fixture.leadPanels['test-2'];
      fixture.releaseLead();
      await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    });
    await check(card.getByText('Respuesta anterior de Bruno', { exact: true })).toHaveCount(0);
    await check(card.getByText('Radier para bodega', { exact: true })).toBeVisible();
    await row(bruno).click();
    await check(card.getByText('No hay datos capturados para esta oportunidad.', { exact: true })).toBeVisible();
    await check(card.getByText('Radier para bodega', { exact: true })).toHaveCount(0);
    assert.deepEqual(await page.evaluate(() => window.inboxFixture.leadReads), ['test-1', 'test-2', 'test-1', 'test-2']);
    assert.deepEqual(posts, []);
  });
  await t.test('keeps the opportunity link for finance and handles a failed checked read', async t => {
    const { page, row, card, posts } = await open(t, { width: 1440, height: 900 });
    await page.evaluate(() => {
      window.inboxFixture.role = 'finanzas';
      window.inboxFixture.leadPanels['test-2'] = { data: { record: { requirement: 'No mostrar este valor' } }, error: { message: 'forbidden' } };
    });
    await row(ana).click();
    await check(card.getByText('Radier para bodega', { exact: true })).toBeVisible();
    await check(card.getByRole('link', { name: 'Cotizar', exact: true })).toHaveCount(0);
    await row(bruno).click();
    await check(card.getByRole('alert')).toHaveText('No se pudieron cargar los datos capturados. Vuelve a abrir la ficha para reintentar.');
    await check(card.getByText(/Radier para bodega|No mostrar este valor|forbidden/)).toHaveCount(0);
    await check(card.getByRole('link', { name: 'Abrir oportunidad', exact: true })).toHaveAttribute('href', '/ventas?oportunidad=test-2');
    await check(card.getByRole('link', { name: 'Cotizar', exact: true })).toHaveCount(0);
    assert.deepEqual(posts, []);
  });
  await t.test('1.2d: a notification link opens a handed-off conversation without an opportunity, read and taken by conversation', async t => {
    const { page, posts, list, row, chat, card } = await open(t, { width: 1440, height: 900 }, '#conversacion=wa-carla');
    const carla = 'Carla Derivada';
    await check(list.getByRole('listitem')).toHaveCount(2);
    // The conversation is selected once it is listed.
    await page.evaluate(() => { const fixture = window.inboxFixture; fixture.conversations.push(fixture.handoff); window.dispatchEvent(new Event('focus')); });
    await check(row(carla)).toHaveAttribute('aria-pressed', 'true');
    await check(row(carla)).toContainText('Quiero hablar con alguien');
    await check(row(carla)).not.toContainText(/OP-/);
    const thread = chat(carla);
    const header = thread.locator('header');
    await check(header.getByRole('heading', { name: carla })).toBeFocused();
    await check(header).toContainText('+56920000001');
    await check(header).not.toContainText('Oportunidad');
    await check(card).toContainText('+56920000001');
    await check(card).toContainText('Sin oportunidad en el CRM');
    await check(card).toContainText('Derivada aVendedora de prueba');
    await check(card.getByRole('link')).toHaveCount(0);
    await check(card.getByRole('region', { name: 'El asistente capturó' })).toHaveCount(0);
    await check(thread.getByRole('list', { name: 'Historial de WhatsApp' })).toContainText('Mensaje de Carla Derivada');
    const attention = thread.getByRole('region', { name: 'Atención del chat' });
    await attention.getByRole('button', { name: 'Tomar chat' }).click();
    await check(attention.getByRole('status')).toHaveText('El asistente confirmó el cambio.');
    assert.deepEqual(posts, [['/api/integrations/whatsapp/chat', { conversation_id: 'wa-carla', action: 'take' }]]);
    // The composer sends by conversation, with exactly one chat key.
    const composer = thread.getByRole('textbox', { name: 'Mensaje de WhatsApp' });
    await composer.fill('Hola Carla');
    await thread.getByRole('button', { name: 'Enviar', exact: true }).click();
    await check(thread.getByText('Hola Carla', { exact: true })).toBeVisible();
    const sent = posts[1];
    assert.deepEqual(sent, ['/api/integrations/whatsapp/messages', { conversation_id: 'wa-carla', client_message_id: sent[1].client_message_id, text: 'Hola Carla' }]);
    assert.deepEqual(Object.keys(sent[1]), ['conversation_id', 'client_message_id', 'text']);
    // A conversation whose handoff is gone is refused with conversation wording.
    // The refusal body is what the composer reads; a 2xx status keeps the browser console free of resource errors.
    await page.route('**/api/integrations/whatsapp/messages', route => route.fulfill({ status: 200, json: { error: 'chat_not_linked' } }));
    await composer.fill('Otra vez');
    await thread.getByRole('button', { name: 'Enviar', exact: true }).click();
    await check(thread.getByRole('form', { name: 'Responder por WhatsApp' }).getByRole('alert')).toHaveText('Esta conversación ya no tiene una derivación abierta.');
    await page.unroute('**/api/integrations/whatsapp/messages');
    const reads = await page.evaluate(() => window.inboxFixture.reads);
    assert.ok(reads.includes('whatsapp_conversation_chat_state:wa-carla') && reads.includes('whatsapp_conversation_messages:wa-carla'), reads.join());
    assert.ok(!reads.some(read => /^whatsapp_(chat_state|opportunity_messages|lead_panel):(wa-carla)?$/.test(read)), 'never read by opportunity');
    assert.deepEqual(await page.evaluate(() => window.inboxFixture.leadReads), []);
    // A linked row next to it keeps the opportunity path.
    await row(ana).click();
    await check(chat(ana).getByRole('list', { name: 'Historial de WhatsApp' })).toContainText('Mensaje de Ana Ejemplo');
    await check(card.getByRole('link', { name: 'Abrir oportunidad', exact: true })).toHaveAttribute('href', '/ventas?oportunidad=test-1');
    assert.ok((await page.evaluate(() => window.inboxFixture.reads)).includes('whatsapp_chat_state:test-1'));
    // The opportunity composer still posts exactly what it posted before.
    await chat(ana).getByRole('textbox', { name: 'Mensaje de WhatsApp' }).fill('Hola Ana');
    await chat(ana).getByRole('button', { name: 'Enviar', exact: true }).click();
    await check(chat(ana).getByText('Hola Ana', { exact: true })).toBeVisible();
    const opportunitySend = posts.at(-1);
    assert.deepEqual(opportunitySend, ['/api/integrations/whatsapp/messages', { opportunity_id: 'test-1', client_message_id: opportunitySend[1].client_message_id, text: 'Hola Ana' }]);
    assert.deepEqual(Object.keys(opportunitySend[1]), ['opportunity_id', 'client_message_id', 'text']);
  });
  await t.test('1.2d T3: «Atender» and a confirmed «Cerrar contingencia» close the open handoff only after the bot confirms', async t => {
    const { page, posts, list, row, chat } = await open(t, { width: 1440, height: 900 }, '#conversacion=wa-carla');
    const carla = 'Carla Derivada';
    await check(list.getByRole('listitem')).toHaveCount(2);
    await page.evaluate(() => { const fixture = window.inboxFixture; fixture.conversations.push(fixture.handoff); window.dispatchEvent(new Event('focus')); });
    const thread = chat(carla);
    const header = thread.locator('header');
    await check(header).toContainText('Derivación pendiente');
    const handoff = thread.getByRole('region', { name: 'Derivación', exact: true });
    const attend = handoff.getByRole('button', { name: 'Atender', exact: true });
    const close = handoff.getByRole('button', { name: 'Cerrar contingencia', exact: true });
    await check(attend).toBeVisible();
    await check(close).toBeVisible();
    // Each reply is what the route returns; `apply` is what the bot's 200 changed in the CRM.
    const replies = [
      { json: { status: 'rejected', error_code: 'invalid_transition' } },
      { json: { status: 'applied', error_code: null }, apply: 'acknowledged' },
      { json: { status: 'rejected', error_code: 'unknown_handoff' } },
      { json: { status: 'applied', error_code: null }, apply: 'resolved' },
    ];
    const handoffPosts = [];
    await page.route('**/api/integrations/whatsapp/handoff', async route => {
      handoffPosts.push(route.request().postDataJSON());
      const next = replies.shift();
      if (next.apply) await page.evaluate(state => {
        const fixture = window.inboxFixture;
        if (state === 'resolved') fixture.conversations = fixture.conversations.filter(row => row !== fixture.handoff);
        else fixture.handoff.handoff = { ...fixture.handoff.handoff, state };
      }, next.apply);
      await route.fulfill({ json: next.json });
    });
    // 409 invalid_transition: shown, nothing changes.
    await attend.click();
    await check(handoff.getByRole('alert')).toContainText('El asistente no aceptó el cambio de estado de la derivación.');
    await check(handoff.getByRole('alert')).toContainText('Código: invalid_transition');
    await check(header).toContainText('Derivación pendiente');
    await check(attend).toBeVisible();
    // 200: the state comes from the re-read, never from the click.
    await attend.click();
    await check(handoff.getByRole('status')).toHaveText('El asistente registró que atiendes la derivación.');
    await check(header).toContainText('En atención');
    await check(attend).toHaveCount(0);
    // Closing needs confirmation; cancelling sends nothing.
    await close.click();
    const dialog = page.getByRole('dialog', { name: '¿Cerrar la contingencia?' });
    await check(dialog).toBeVisible();
    await dialog.getByRole('button', { name: 'Cancelar', exact: true }).click();
    await check(dialog).toHaveCount(0);
    assert.equal(handoffPosts.length, 2);
    // 422 unknown_handoff: shown, the handoff stays open.
    await close.click();
    await dialog.getByRole('button', { name: 'Cerrar contingencia', exact: true }).click();
    await check(handoff.getByRole('alert')).toContainText('El asistente no reconoce esta derivación.');
    await check(handoff.getByRole('alert')).toContainText('Código: unknown_handoff');
    await check(header).toContainText('En atención');
    await close.click();
    await dialog.getByRole('button', { name: 'Cerrar contingencia', exact: true }).click();
    // Resolved without an opportunity: the conversation leaves the list.
    await check(row(carla)).toHaveCount(0);
    await check(list.getByRole('listitem')).toHaveCount(2);
    assert.deepEqual(handoffPosts, [
      { conversation_id: 'wa-carla', action: 'acknowledge' }, { conversation_id: 'wa-carla', action: 'acknowledge' },
      { conversation_id: 'wa-carla', action: 'resolve' }, { conversation_id: 'wa-carla', action: 'resolve' },
    ]);
    assert.deepEqual(posts, [], 'no chat command or message was sent');
    // A linked opportunity without a handoff shows no handoff controls.
    await row(ana).click();
    await check(chat(ana).getByRole('region', { name: 'Derivación', exact: true })).toHaveCount(0);
    await check(chat(ana).locator('header')).not.toContainText(/Derivación|En atención/);
  });
  await t.test('R3-002/R4-003: take and «Atender» in flight together keep independent sending states', async t => {
    const { page, list, chat } = await open(t, { width: 1440, height: 900 }, '#conversacion=wa-carla');
    const carla = 'Carla Derivada';
    await check(list.getByRole('listitem')).toHaveCount(2);
    await page.evaluate(() => { const fixture = window.inboxFixture; fixture.conversations.push(fixture.handoff); window.dispatchEvent(new Event('focus')); });
    const thread = chat(carla);
    const attention = thread.getByRole('region', { name: 'Atención del chat' });
    const handoff = thread.getByRole('region', { name: 'Derivación', exact: true });
    const take = attention.getByRole('button', { name: 'Tomar chat' });
    const attend = handoff.getByRole('button', { name: 'Atender', exact: true });
    await check(attend).toBeEnabled();
    // Each request waits until the test releases it.
    const held = { chat: [], handoff: [] };
    for (const kind of ['chat', 'handoff']) {
      await page.route(`**/api/integrations/whatsapp/${kind}`, async route => {
        await new Promise(resolve => held[kind].push(resolve));
        await route.fulfill({ json: { status: 'applied', error_code: null } });
      });
    }
    const release = async kind => { await check.poll(() => held[kind].length).toBe(1); held[kind].shift()(); };
    // Take finishes first: its re-read must not re-enable «Atender».
    await take.click();
    await attend.click();
    await check(take).toBeDisabled();
    await check(attend).toBeDisabled();
    await release('chat');
    await check(attention.getByRole('status')).toHaveText('El asistente confirmó el cambio.');
    await check(take).toBeEnabled();
    await check(attend).toBeDisabled();
    await check(handoff.getByRole('status')).toHaveText('Enviando al asistente…');
    await release('handoff');
    await check(handoff.getByRole('status')).toHaveText('El asistente registró que atiendes la derivación.');
    await check(attend).toBeEnabled();
    // «Atender» finishes first: its re-read must not re-enable the take.
    await take.click();
    await attend.click();
    await release('handoff');
    await check(handoff.getByRole('status')).toHaveText('El asistente registró que atiendes la derivación.');
    await check(attend).toBeEnabled();
    await check(take).toBeDisabled();
    await check(attention.getByRole('status')).toHaveText('Enviando al asistente…');
    await release('chat');
    await check(take).toBeEnabled();
  });
  await t.test('R3-003: the opportunity-keyed «Atender» and «Cerrar contingencia» post the opportunity and keep the row', async t => {
    const { page, list, row, chat } = await open(t, { width: 1440, height: 900 });
    const diego = 'Diego Vinculado';
    await page.evaluate(() => { const fixture = window.inboxFixture; fixture.conversations.push(fixture.linkedHandoff); window.dispatchEvent(new Event('focus')); });
    await row(diego).click();
    const thread = chat(diego);
    const header = thread.locator('header');
    await check(header).toContainText('OP-303');
    await check(header).toContainText('Derivación pendiente');
    const handoff = thread.getByRole('region', { name: 'Derivación', exact: true });
    const handoffPosts = [];
    await page.route('**/api/integrations/whatsapp/handoff', async route => {
      const body = route.request().postDataJSON();
      handoffPosts.push(body);
      await page.evaluate(action => {
        const row = window.inboxFixture.linkedHandoff;
        row.handoff = action === 'resolve' ? null : { ...row.handoff, state: 'acknowledged' };
      }, body.action);
      await route.fulfill({ json: { status: 'applied', error_code: null } });
    });
    await handoff.getByRole('button', { name: 'Atender', exact: true }).click();
    await check(header).toContainText('En atención');
    await check(handoff.getByRole('button', { name: 'Atender', exact: true })).toHaveCount(0);
    await handoff.getByRole('button', { name: 'Cerrar contingencia', exact: true }).click();
    await page.getByRole('dialog', { name: '¿Cerrar la contingencia?' }).getByRole('button', { name: 'Cerrar contingencia', exact: true }).click();
    await check(handoff.getByRole('status')).toHaveText('El asistente cerró la contingencia.');
    await check(handoff.getByRole('button')).toHaveCount(0);
    await check(header).not.toContainText(/Derivación pendiente|En atención/);
    // The opportunity stays listed and its chat stays open.
    await check(row(diego)).toContainText('OP-303');
    await check(list.getByRole('listitem')).toHaveCount(3);
    assert.deepEqual(handoffPosts, [{ opportunity_id: 'test-3', action: 'acknowledge' }, { opportunity_id: 'test-3', action: 'resolve' }]);
  });
  await t.test('phone and medium desktop panes support keyboard navigation and preserve the draft', async t => {
    const { page, posts, list, row, chat, card, toggle } = await open(t, { width: 320, height: 500 });
    await row(ana).focus();
    await page.keyboard.press('Enter');
    await check(chat(ana)).toBeVisible();
    await check(list).toBeHidden();
    await check(card).toBeHidden();
    await check(chat(ana).getByRole('heading', { name: ana })).toBeFocused();
    await check.poll(() => page.evaluate(() => document.documentElement.scrollWidth)).toBe(320);
    const [threadBox, composeBox, toggleBox] = await Promise.all([
      chat(ana).boundingBox(), chat(ana).getByRole('form', { name: 'Responder por WhatsApp' }).boundingBox(), toggle(ana).boundingBox(),
    ]);
    assert.ok(threadBox.y + threadBox.height >= composeBox.y + composeBox.height, 'composer fits short phone viewport');
    assert.ok(toggleBox.width <= 45 && toggleBox.height >= 40, 'narrow chat uses a compact icon with a usable hit area');
    const composer = chat(ana).getByRole('textbox', { name: 'Mensaje de WhatsApp' });
    await composer.fill('Borrador sin enviar');
    await toggle(ana).focus();
    await page.keyboard.press('Enter');
    await check(card).toBeVisible();
    await check(chat(ana)).toBeHidden();
    await check(card.getByRole('link', { name: 'Abrir oportunidad' })).toBeVisible();
    await check(card.getByText('Radier para bodega', { exact: true })).toBeVisible();
    await check.poll(() => page.evaluate(() => document.documentElement.scrollWidth)).toBe(320);
    await check(card.getByRole('button', { name: 'Cerrar ficha del cliente' })).toBeFocused();
    await page.keyboard.press('Enter');
    await check(card).toBeHidden();
    await check(toggle(ana)).toBeFocused();
    await check(composer).toHaveValue('Borrador sin enviar');
    await page.getByRole('button', { name: 'Volver a la lista' }).focus();
    await page.keyboard.press('Enter');
    await check(list).toBeVisible();
    await check(chat(ana)).toBeHidden();
    await check(row(ana)).toBeFocused();
    await check(row(ana)).toHaveAttribute('aria-pressed', 'true');
    await page.setViewportSize({ width: 1200, height: 800 });
    await check(list).toBeVisible();
    await check(chat(ana)).toBeVisible();
    await check(card).toBeHidden();
    await toggle(ana).click();
    await check(list).toBeHidden();
    await check(chat(ana)).toBeVisible();
    await check(card).toBeVisible();
    await check(composer).toHaveValue('Borrador sin enviar');
    const [center, right] = await Promise.all([chat(ana).boundingBox(), card.boundingBox()]);
    assert.ok(center.x + center.width <= right.x, 'card replaces the list on medium desktop');
    await check.poll(() => page.evaluate(() => document.documentElement.scrollWidth)).toBe(1200);
    assert.deepEqual(posts, []);
  });
});

describe('grouped contact inbox', () => {
  test('S3d/S3d.1: ordered contacts, alias selection, ordered history and a stable draft', { timeout: 30000 }, async t => {
    const open = await openInbox();
    const { page, list, row, chat, card, posts } = await open(t, { width: 1440, height: 900 }, '#conversacion=group-dos');
    await check(row(ana)).toBeVisible();
    await showContacts(page);
    await check(list.getByRole('listitem')).toHaveCount(4);
    await check(list.getByRole('listitem').first()).toContainText(groupedName);
    await check(row(groupedName)).toContainText('Listo para cotizar');
    await check(row('Solo ficha')).toContainText('Inactivo');
    await check(row(groupedName)).toHaveAttribute('aria-pressed', 'true');
    const thread = chat(groupedName);
    await check(thread.locator('header')).toContainText('Productos solicitados');
    const history = thread.getByRole('list', { name: 'Historial de WhatsApp' }).getByRole('listitem');
    await check(history).toHaveText([/Primer mensaje/, /Ganada.*Venta cerrada.*Radier/s, /Perdida.*Venta desistida.*Hormigón/s, /Segundo mensaje/]);
    await check(history.nth(1).locator('time')).toHaveAttribute('datetime', '2026-11-18T11:00:00.000Z');
    const composer = thread.getByRole('textbox', { name: 'Mensaje de WhatsApp' });
    await composer.fill('Borrador de contacto');
    await page.evaluate(() => { window.inboxFixture.contactRows.reverse(); window.dispatchEvent(new Event('focus')); });
    await check(list.getByRole('listitem').first()).toContainText('Solo ficha');
    await check(row(groupedName)).toHaveAttribute('aria-pressed', 'true');
    await check(composer).toHaveValue('Borrador de contacto');
    await thread.getByRole('button', { name: 'Tomar chat' }).click();
    await check(thread.getByText('El asistente confirmó el cambio.')).toBeVisible();
    await thread.getByRole('button', { name: 'Liberar chat' }).click();
    await thread.getByRole('button', { name: 'Enviar', exact: true }).click();
    await check(thread.getByText('Borrador de contacto', { exact: true })).toBeVisible();
    await page.evaluate(() => {
      const fixture = window.inboxFixture;
      const message = { kind: 'message', conversation_id: 'group-dos', message_id: 'new-inbound', sent_at: '2026-11-18T14:00:00Z' };
      fixture.contactHistory.group.push({ ...message, direction: 'inbound', sender: 'customer', text: 'Nuevo mensaje entrante' });
      fixture.contactHistory.upsert = [{ ...message, message_id: 'other-echo', conversation_id: 'other-episode', direction: 'outbound', sender: 'seller', text: 'Eco de otro contacto' }];
      fixture.contactRows.find(row => row.contact_id === 'upsert').episode_ids = ['other-episode'];
      window.dispatchEvent(new Event('focus'));
    });
    await check(thread.getByText('Nuevo mensaje entrante')).toBeVisible();
    await check(thread.getByText('Borrador de contacto', { exact: true })).toHaveCount(1);
    await page.evaluate(() => {
      const fixture = window.inboxFixture;
      fixture.contactHistory.group.push({ ...fixture.contactHistory.group.at(-1), message_id: 'fixture-sent', conversation_id: 'group-uno', direction: 'outbound', sender: 'seller', text: 'Borrador de contacto', seller_name: 'Eco del CRM' });
      window.dispatchEvent(new Event('focus'));
    });
    await check(thread.getByText('Eco del CRM')).toBeVisible();
    await check(thread.getByText('Borrador de contacto', { exact: true })).toHaveCount(1);
    assert.deepEqual(posts, [
      ['/api/integrations/whatsapp/chat', { contact_id: 'group', action: 'take' }],
      ['/api/integrations/whatsapp/chat', { contact_id: 'group', action: 'release' }],
      ['/api/integrations/whatsapp/messages', { contact_id: 'group', client_message_id: posts[2][1].client_message_id, text: 'Borrador de contacto' }],
    ]);
    await row('Solo ficha').click();
    await check(chat('Solo ficha').getByText('Eco de otro contacto')).toBeVisible();
    await check(chat('Solo ficha').getByText('Borrador de contacto', { exact: true })).toHaveCount(0);
    await page.evaluate(() => { delete window.inboxFixture.contactHistory.upsert; window.dispatchEvent(new Event('focus')); });
    await check(chat('Solo ficha').locator('header')).toContainText('future_stage');
    await check(chat('Solo ficha').getByText('No se encontró el historial de este contacto.')).toBeVisible();
    await check(card.getByRole('button', { name: 'Crear oportunidad' })).toHaveCount(0);
    await page.setViewportSize({ width: 320, height: 560 });
    const smallChat = chat('Solo ficha');
    await check(smallChat.getByRole('button', { name: 'Enviar', exact: true })).toBeInViewport();
    await check.poll(() => page.evaluate(() => document.documentElement.scrollWidth)).toBe(320);
  });
  test('S3d.2/S3d.3: the second notice stays on its sale and the cross-episode case stays on its selected ficha', { timeout: 30000 }, async t => {
    const open = await openInbox();
    const { page, row, card, posts } = await open(t, { width: 1440, height: 900 }, '', [
      { pathname: '/api/integrations/whatsapp/handoff', text: 'Failed to load resource: the server responded with a status of 409 (Conflict)' },
      { pathname: '/api/integrations/whatsapp/handoff', text: 'Failed to load resource: the server responded with a status of 404 (Not Found)' },
    ]);
    await check(row(ana)).toBeVisible();
    await showContacts(page);
    await page.evaluate(() => {
      const contact = window.inboxFixture.contactRows[0];
      contact.episode_ids.push('group-later');
      contact.handoffs[1].conversation_id = 'group-later';
      contact.contexts[1].handoff = null; // historical sale alias cannot preflight the later case
      window.dispatchEvent(new Event('focus'));
    });
    await check(row(groupedName)).toBeVisible();
    await row(groupedName).click();
    const requests = [];
    await page.route('**/api/integrations/whatsapp/contact-opportunity', async route => {
      requests.push(route.request().postDataJSON());
      await route.fulfill({ json: { opportunity_id: 'sale-dos', notice: { status: 'retryable' } } });
    });
    await page.route('**/api/integrations/whatsapp/handoff', async route => {
      const body = route.request().postDataJSON();
      requests.push(body);
      if (body.action === 'acknowledge') {
        await page.evaluate(() => {
          const contact = window.inboxFixture.contactRows[0];
          contact.handoffs[1].state = 'acknowledged';
        });
        await route.fulfill({ json: { status: 'applied' } });
      } else if (body.expected_handoff_id === 'case-dos') {
        await page.evaluate(() => {
          const contact = window.inboxFixture.contactRows[0];
          contact.handoffs[1].handoff_id = 'case-replacement';
          contact.handoffs[1].state = 'notified';
        });
        await route.fulfill({ status: 409, json: { error: 'handoff_changed' } });
      } else {
        await page.evaluate(() => {
          const contact = window.inboxFixture.contactRows[0];
          contact.handoffs.pop();
          contact.contexts[1].handoff = null;
        });
        await route.fulfill({ status: 404, json: { error: 'no_open_handoff' } });
      }
    });
    const secondSale = card.getByRole('region', { name: /Venta dos/ });
    await check(card.getByRole('button', { name: 'Reintentar aviso' })).toHaveCount(2);
    await secondSale.getByRole('button', { name: 'Reintentar aviso' }).click();
    const secondCase = card.getByRole('region', { name: 'Caso case-dos' });
    await check(card.getByRole('button', { name: 'Atender', exact: true })).toHaveCount(2);
    assert.ok((await page.evaluate(() => window.inboxFixture.reads)).includes('whatsapp_episode_handoff_state:sale-dos:group-later'));
    await secondCase.getByRole('button', { name: 'Atender', exact: true }).click();
    await check(card.getByRole('status').filter({ hasText: 'El asistente registró que atiendes la derivación.' })).toBeVisible();
    await secondCase.getByRole('button', { name: 'Resolver', exact: true }).click();
    await page.getByRole('dialog', { name: /case-dos/ }).getByRole('button', { name: 'Resolver', exact: true }).click();
    await check(card.getByRole('alert')).toContainText('La derivación cambió. No se realizó la acción.');
    const replacement = card.getByRole('region', { name: 'Caso case-replacement' });
    await check(replacement).toBeVisible();
    assert.equal(requests.length, 3, 'a refresh does not retry the selected or replacement case');
    await replacement.getByRole('button', { name: 'Resolver', exact: true }).click();
    await page.getByRole('dialog', { name: /case-replacement/ }).getByRole('button', { name: 'Resolver', exact: true }).click();
    await check(card.getByRole('alert')).toContainText('La derivación ya no está abierta. No se realizó la acción.');
    await check(replacement).toHaveCount(0);
    await check(card.getByRole('region', { name: 'Caso case-uno' })).toBeVisible();
    assert.deepEqual(requests, [{ action: 'resend', opportunity_id: 'sale-dos' },
      { action: 'acknowledge', opportunity_id: 'sale-dos', conversation_id: 'group-later', expected_handoff_id: 'case-dos' },
      { action: 'resolve', opportunity_id: 'sale-dos', conversation_id: 'group-later', expected_handoff_id: 'case-dos' },
      { action: 'resolve', opportunity_id: 'sale-dos', conversation_id: 'group-later', expected_handoff_id: 'case-replacement' }]);
    assert.deepEqual(posts, []);
  });
  test('existing opportunity: choose an episode and sale, send one link and show the event receipt', { timeout: 30000 }, async t => {
    const open = await openInbox();
    const { page, row, card, posts } = await open(t, { width: 1440, height: 900 });
    await showContacts(page);
    await row('Solo ficha').click();
    await page.evaluate(() => {
      const contact = window.inboxFixture.contactRows.find(row => row.contact_id === 'upsert');
      contact.episode_ids = ['choice-uno', 'choice-dos'];
      contact.opportunity_link.can_create = true;
      window.dispatchEvent(new Event('focus'));
    });
    const requests = [];
    const opportunity_id = '92000000-0000-4000-8000-000000000099';
    await page.route('**/api/integrations/whatsapp/contact-opportunity', async route => {
      const body = route.request().postDataJSON();
      requests.push(body);
      if (body.action === 'link_candidates') return route.fulfill({ json: { opportunities: [{ opportunity_id, code: 'OP-EXISTING', title: 'Venta existente' }] } });
      return route.fulfill({ json: { opportunity_id, event_id: 'crm-existing-proof', notice: { status: 'applied', http_status: 200 }, bot_result: 'applied' } });
    });
    await card.getByRole('button', { name: 'Vincular oportunidad existente' }).click();
    const dialog = page.getByRole('dialog', { name: 'Vincular oportunidad existente' });
    const submit = dialog.getByRole('button', { name: 'Confirmar vínculo' });
    await check(submit).toBeDisabled();
    assert.deepEqual(requests, []);
    await dialog.getByLabel('Conversación de WhatsApp').selectOption('choice-dos');
    await dialog.getByLabel('Oportunidad existente').selectOption(opportunity_id);
    await submit.click();
    await check(card.getByRole('status').filter({ hasText: 'crm-existing-proof' })).toContainText('200 applied');
    assert.deepEqual(requests, [
      { action: 'link_candidates', contact_id: 'upsert', conversation_id: 'choice-dos' },
      { action: 'link_existing', contact_id: 'upsert', conversation_id: 'choice-dos', opportunity_id },
    ]);
    assert.deepEqual(posts, []);
  });
  test('S3d.2: creation needs a real episode and an explicit choice if there are two', { timeout: 30000 }, async t => {
    const open = await openInbox();
    const { page, row, card, posts } = await open(t, { width: 1440, height: 900 });
    await check(row(ana)).toBeVisible();
    await showContacts(page);
    await check(row('Solo ficha')).toBeVisible();
    await row('Solo ficha').click();
    const create = card.getByRole('button', { name: 'Crear oportunidad', exact: true });
    await check(create).toHaveCount(0);
    await page.evaluate(() => {
      const contact = window.inboxFixture.contactRows.find(row => row.contact_id === 'upsert');
      contact.episode_ids = ['choice-uno', 'choice-dos'];
      contact.opportunity_link.can_create = true;
      window.dispatchEvent(new Event('focus'));
    });
    const requests = [];
    await page.route('**/api/integrations/whatsapp/contact-opportunity', async route => {
      requests.push(route.request().postDataJSON());
      await route.fulfill({ json: { opportunity_id: 'new-opportunity', notice: { status: 'applied' } } });
    });
    await check(create).toBeVisible();
    await create.click();
    const dialog = page.getByRole('dialog', { name: 'Crear oportunidad' });
    const submit = dialog.getByRole('button', { name: 'Crear oportunidad', exact: true });
    await check(dialog).toBeVisible();
    await dialog.getByLabel('Título de la oportunidad').fill('Radier');
    const episodes = dialog.getByLabel('Conversación de WhatsApp');
    await check(episodes).toHaveValue('');
    await check(submit).toBeDisabled();
    assert.deepEqual(requests, []);
    await episodes.selectOption('choice-dos');
    await submit.click();
    await check(dialog).toHaveCount(0);
    assert.deepEqual(requests, [{ action: 'create', conversation_id: 'choice-dos', title: 'Radier', sale_type: 'Instalación', modality: 'instalacion', due_date: null }]);
    assert.deepEqual(posts, []);
  });
  test('S5: the client card lists every sale of the client and creates a CRM-only sale while the chat serves another', { timeout: 30000 }, async t => {
    const open = await openInbox();
    const { page, row, card, posts } = await open(t, { width: 1440, height: 900 }, '#conversacion=group-uno');
    await check(row(ana)).toBeVisible();
    await showContacts(page);
    await check(row(groupedName)).toHaveAttribute('aria-pressed', 'true');
    const sale = (opportunity_id, code, title, stage, extra = {}) => ({ opportunity_id, code, title, stage, lost: false, serving: false, ...extra });
    await page.evaluate(sales => {
      window.inboxFixture.clientSales.group = { customer_id: 'client-1', opportunities: sales };
      window.dispatchEvent(new Event('focus'));
    }, [sale('new-sale', 'OP-NEW', 'Venta nueva', 'nueva'), sale('sale-uno', 'OP-1', 'Venta uno', 'nueva', { serving: true }),
      sale('won-sale', 'OP-OLD', 'Venta antigua', 'entregada'), sale('lost-sale', 'OP-LOST', 'Venta perdida', 'nueva', { lost: true })]);
    const sales = card.getByRole('region', { name: 'Oportunidades del cliente' });
    await check(sales.getByRole('heading', { level: 4 })).toHaveText(['OP-NEWVenta nueva', 'OP-1Venta uno', 'OP-OLDVenta antigua', 'OP-LOSTVenta perdida']);
    await check(sales.getByRole('region', { name: 'OP-1 · Venta uno' })).toContainText('Atiende este chat');
    await check(sales.getByText('Atiende este chat')).toHaveCount(1);
    await check(sales.getByRole('region', { name: 'OP-OLD · Venta antigua' })).toContainText('Venta Aprobada');
    await check(sales.getByRole('region', { name: 'OP-LOST · Venta perdida' })).toContainText('Perdida');
    await check(sales.getByRole('region', { name: 'OP-NEW · Venta nueva' }).getByRole('link', { name: 'Abrir oportunidad' }))
      .toHaveAttribute('href', '/ventas?oportunidad=new-sale');
    // The linked sale keeps its notice status and captured data.
    await check(sales.getByRole('region', { name: 'OP-1 · Venta uno' })).toContainText('El asistente capturó');

    const requests = [];
    await page.route('**/api/integrations/whatsapp/contact-opportunity', route => { requests.push(route.request().postDataJSON()); return route.abort(); });
    await card.getByRole('button', { name: 'Crear oportunidad', exact: true }).click();
    const dialog = page.getByRole('dialog', { name: 'Crear oportunidad' });
    await check(dialog).toContainText('El asistente de WhatsApp sigue atendiendo OP-1.');
    await check(dialog.getByLabel('Conversación de WhatsApp')).toHaveCount(0);
    const readsBefore = await page.evaluate(() => window.inboxFixture.reads.filter(read => read === 'whatsapp_contact_client_opportunities:group').length);
    await dialog.getByLabel('Título de la oportunidad').fill('Otra obra');
    await dialog.getByRole('button', { name: 'Crear oportunidad', exact: true }).click();
    await check(dialog).toHaveCount(0);
    const inserts = await page.evaluate(() => window.inboxFixture.inserts);
    assert.equal(inserts.length, 1);
    const [row0] = inserts[0].rows;
    assert.match(row0.codigo, /^OP-2026-\d{4}$/);
    assert.deepEqual({ ...row0, codigo: undefined, fecha_inicio: undefined }, { codigo: undefined, fecha_inicio: undefined, titulo: 'Otra obra', cliente_id: 'client-1',
      tipo_venta: 'Instalación', origen: 'WhatsApp', modalidad_requerimiento: 'instalacion', estado_pipeline: 'nueva', fecha_limite: null,
      monto_abonado: 0, asignado_a: null, productos: [] });
    await check.poll(() => page.evaluate(() => window.inboxFixture.reads.filter(read => read === 'whatsapp_contact_client_opportunities:group').length))
      .toBeGreaterThan(readsBefore);
    assert.deepEqual(requests, [], 'a CRM-only sale never notifies the assistant');
    assert.deepEqual(posts, []);
  });
  test('ownership S1: a chat row shows its unanswered customer messages; a seller-held one is urgent', { timeout: 30000 }, async t => {
    const open = await openInbox();
    const { page, row, posts } = await open(t, { width: 1440, height: 900 });
    await check(row(ana)).toBeVisible();
    await showContacts(page);
    await page.evaluate(() => {
      const [group, upsert] = window.inboxFixture.contactRows;
      Object.assign(group, { owner: 'human', holder_name: 'Vendedora de prueba', unanswered: 3 });
      Object.assign(upsert, { unanswered: 1 });
      window.dispatchEvent(new Event('focus'));
    });
    const badge = name => row(name).getByLabel(/sin responder/);
    await check(badge(groupedName)).toHaveText('3');
    await check(badge(groupedName)).toHaveAttribute('aria-label', '3 mensajes sin responder');
    await check(row(groupedName)).toHaveAttribute('data-urgent', 'true');
    await check(row(groupedName)).toContainText('Urgente');
    await check(badge('Solo ficha')).toHaveAttribute('aria-label', '1 mensaje sin responder');
    await check(row('Solo ficha')).not.toHaveAttribute('data-urgent', 'true');
    await check(row('Solo ficha')).not.toContainText('Urgente');
    // A reply clears the count: the row shows no badge.
    await page.evaluate(() => { window.inboxFixture.contactRows[0].unanswered = 0; window.dispatchEvent(new Event('focus')); });
    await check(badge(groupedName)).toHaveCount(0);
    await check(row(groupedName)).not.toHaveAttribute('data-urgent', 'true');
    assert.deepEqual(posts, []);
  });
  test('S3d.2: in-flight commands and feedback stay with their selected cases', { timeout: 30000 }, async t => {
    const open = await openInbox();
    const { page, row, card, posts } = await open(t, { width: 1440, height: 900 }, '', [
      { pathname: '/api/integrations/whatsapp/handoff', text: 'Failed to load resource: the server responded with a status of 409 (Conflict)' },
    ]);
    await showContacts(page);
    await row(groupedName).click();
    const first = card.getByRole('region', { name: 'Caso case-uno' });
    const second = card.getByRole('region', { name: 'Caso case-dos' });
    const attend = item => item.getByRole('button', { name: 'Atender', exact: true });
    const resolve = item => item.getByRole('button', { name: 'Resolver', exact: true });
    const section = card.getByRole('region', { name: 'Casos derivados' });
    const requests = [];
    const held = new Map();
    await page.route('**/api/integrations/whatsapp/handoff', route => {
      const body = route.request().postDataJSON();
      requests.push(body);
      held.set(body.expected_handoff_id, route);
    });
    const finish = async (id, response) => {
      const route = held.get(id);
      held.delete(id);
      await route.fulfill(response);
    };
    const secondRequest = { action: 'acknowledge', opportunity_id: 'sale-dos', conversation_id: 'group-dos', expected_handoff_id: 'case-dos' };
    const firstRequest = { action: 'resolve', opportunity_id: 'sale-uno', conversation_id: 'group-uno', expected_handoff_id: 'case-uno' };

    await check(attend(second)).toBeEnabled();
    await attend(second).evaluate(button => { button.click(); button.click(); });
    await check(attend(second)).toBeDisabled();
    await check(resolve(second)).toBeDisabled();
    await check(resolve(first)).toBeEnabled();
    await check.poll(() => requests).toEqual([secondRequest]);
    await resolve(first).click();
    await resolve(page.getByRole('dialog', { name: /case-uno/ })).click();
    await check.poll(() => requests).toEqual([secondRequest, firstRequest]);
    assert.equal(held.size, 2, 'both responses are still held');
    await check(attend(first)).toBeDisabled();
    await check(resolve(first)).toBeDisabled();

    // A's rejection refreshes the cards while B's response is still held.
    const reads = () => page.evaluate(() => window.inboxFixture.reads.filter(read => read === 'whatsapp_contact_inbox:').length);
    const before = await reads();
    await finish('case-uno', { json: { status: 'rejected' } });
    await check(first.getByRole('alert')).toHaveText('El asistente rechazó el cambio de la derivación.');
    await check.poll(reads).toBeGreaterThan(before);
    await check(attend(first)).toBeEnabled();
    await check(attend(second)).toBeDisabled();
    await check(resolve(second)).toBeDisabled();
    await check(second.getByRole('alert')).toHaveCount(0);
    await attend(second).evaluate(button => button.click());
    await resolve(second).evaluate(button => button.click());
    await check(page.getByRole('dialog')).toHaveCount(0);
    assert.deepEqual(requests, [secondRequest, firstRequest]);

    await page.evaluate(() => {
      const contact = window.inboxFixture.contactRows[0];
      contact.handoffs[1].handoff_id = contact.contexts[1].handoff.handoff_id = 'case-replacement';
    });
    await finish('case-dos', { status: 409, json: { error: 'handoff_changed' } });
    const replacement = card.getByRole('region', { name: 'Caso case-replacement' });
    await check(section.getByText('Caso case-dos: La derivación cambió. No se realizó la acción.', { exact: true })).toBeVisible();
    await check(second).toHaveCount(0);
    await check(attend(replacement)).toBeEnabled();
    await check(replacement.getByRole('alert')).toHaveCount(0);
    await check(first.getByRole('alert')).toHaveText('El asistente rechazó el cambio de la derivación.');
    assert.deepEqual(requests, [secondRequest, firstRequest], 'no automatic retry or replacement action');

    await attend(first).click();
    const thirdRequest = { ...firstRequest, action: 'acknowledge' };
    await check.poll(() => requests).toEqual([secondRequest, firstRequest, thirdRequest]);
    await row('Solo ficha').click();
    await finish('case-uno', { json: { status: 'retryable' } });
    await check(card.getByText('Solo ficha', { exact: true })).toBeVisible();
    await check(section).toHaveCount(0);
    await row(groupedName).click();
    await check(attend(first)).toBeEnabled();
    await check(section.getByRole('alert')).toHaveCount(0);
    await check(section.getByRole('status')).toHaveCount(0);
    assert.deepEqual(requests, [secondRequest, firstRequest, thirdRequest]);
    assert.deepEqual(posts, []);
  });
});
