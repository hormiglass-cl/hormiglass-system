import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, readFile, readdir, rm, realpath } from 'node:fs/promises';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import path from 'node:path';
import { tmpdir } from 'node:os';
import { chromium } from 'playwright';
import { expect } from '@playwright/test';

import { isolatedFrameCss, captureInitialLayout, assertLayout, assertMobileNavigation } from './whatsapp-visual.mjs';

const require = createRequire(import.meta.url);
const root = path.resolve(import.meta.dirname, '..');

// Only the isolated render harness is served: never start Next, auth or the CRM.
test('isolated real WhatsApp frontend interactions (S1–S6)', { timeout: 25000 }, async t => {
  const scratch = await realpath(await mkdtemp(path.join(tmpdir(), 'whatsapp-harness-')));
  const review = path.join(scratch, 'review');
  await mkdir(review, { recursive: true });
  let server, browser, page, completed = false;
  const errors = [], external = [], requestErrors = [];
  t.after(async () => {
    if (!completed && page && !page.isClosed()) {
      try { await page.screenshot({ path: path.join(review, 'failure.png'), fullPage: true, animations: 'disabled', timeout: 2000 }); }
      catch (error) { console.log(`Failure screenshot unavailable: ${error.message}`); }
    }
    await browser?.close();
    if (server) await new Promise(resolve => server.close(resolve));
    await rm(scratch, { recursive: true, force: true });
    console.log(JSON.stringify({ browserErrors: errors, externalRequests: external, requestErrors, scratchCleaned: scratch }));
  });
  await writeFile(path.join(scratch, 'loader.cjs'), `const ts = require(${JSON.stringify(require.resolve('typescript'))});
module.exports = function(source) { return ts.transpileModule(source, { compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 } }).outputText; };`);
  await writeFile(path.join(scratch, 'style.cjs'), `module.exports = function() {}; module.exports.pitch = function(request) { return 'const css = require(' + JSON.stringify('!!' + request) + '); const style = document.createElement("style"); style.textContent = css.toString(); document.head.appendChild(style); module.exports = css.locals;'; };`);
  await writeFile(path.join(scratch, 'css.cjs'), `module.exports = function(source) {
  // Webpack seals its loader context; shadow readonly/inherited properties on a fresh context.
  const context = Object.create(this);
  Object.defineProperties(context, {
    currentTraceSpan: {value: require(${JSON.stringify(require.resolve('next/dist/trace'))}).trace('isolated-css')},
    getOptions: {value: () => ({esModule:false, modules:{localIdentName:'whatsapp__[local]', getLocalIdent:(loaderContext, localIdentName, localName) => 'whatsapp__' + localName}, postcss:async () => ({postcss:require(${JSON.stringify(require.resolve('postcss'))})})})}
  });
  return require(${JSON.stringify(require.resolve('next/dist/build/webpack/loaders/css-loader/src/index.js'))}).default.call(context, source);
};`);
  const stubs = {
    'navigation': `export const useRouter = () => ({push: href => window.dispatchEvent(new CustomEvent('navigate', {detail: href}))}); export const usePathname = () => '/conversaciones'; export const useSearchParams = () => new URLSearchParams();`,
    'link': `import React from 'react'; export default function Link({href, prefetch, children, ...props}) { return <a {...props} href={href} onClick={e => { e.preventDefault(); window.dispatchEvent(new CustomEvent('navigate', {detail: href})); }}>{children}</a>; }`,
    'auth': `export const useAuth = () => ({currentUser: {id: 'isolated-user', nombre: 'Demo', rol: 'admin'}});`,
    'breadcrumb': `export const useBreadcrumb = () => ({});`,
    'feedback': `export const useToast = () => () => {}; export const useConfirm = () => async () => true;`,
    'supabase': `window.dbWrites = []; window.realFeed = []; window.realCount = 2; window.feedLoading = true;
      const pending = [];
      window.releaseFeed = () => { window.feedLoading = false; pending.splice(0).forEach(resolve => resolve({data: window.realFeed, count: window.realCount})); };
      const client = { from: table => {
        let write = false, head = false; const calls = [];
        const q = new Proxy({}, {get: (_, key) => key === 'then' ? (resolve => {
          if (write) window.dbWrites.push({table, calls});
          if (!write && !head && window.feedLoading) { pending.push(resolve); return; }
          resolve({data: head ? null : window.realFeed, count: window.realCount});
        }) : (...args) => {
          calls.push({method: key, args});
          if (key === 'select') head = args[1]?.head === true;
          if (['insert', 'upsert', 'update', 'delete'].includes(key)) write = true;
          return q;
        }}); return q;
      }, channel: () => ({on() {return this;}, subscribe() {return this;}}), removeChannel: () => {} }; export const createClient = () => client;`,
  };
  for (const [name, source] of Object.entries(stubs)) await writeFile(path.join(scratch, `${name}.tsx`), source);
  await writeFile(path.join(scratch, 'entry.tsx'), `
import React, { useState } from 'react';
import { createRoot } from 'react-dom/client';
import { ConversationProvider } from ${JSON.stringify(path.join(root, 'lib/whatsapp/store.tsx'))};
import { DemoInbox as ConversacionesPage } from ${JSON.stringify(path.join(root, 'components/whatsapp/DemoInbox.tsx'))};
import { ChatWorkspace } from ${JSON.stringify(path.join(root, 'components/whatsapp/ChatWorkspace.tsx'))};
import { OpportunityActivity } from ${JSON.stringify(path.join(root, 'components/whatsapp/OpportunityActivity.tsx'))};
import { Navbar } from ${JSON.stringify(path.join(root, 'components/Navbar.tsx'))};
import { ClientChatHarness, RealOpportunityHarness } from ${JSON.stringify(path.join(root, 'tests/fixtures/whatsapp-browser-entry.tsx'))};
import NotificacionesPage from ${JSON.stringify(path.join(root, 'app/notificaciones/page.tsx'))};
function Harness() {
  const [id, setId] = useState(1), [actions, setActions] = useState(0), [closed, setClosed] = useState(false), [reportedTab, setReportedTab] = useState('none');
  const [route, setRoute] = useState('/conversaciones');
  React.useEffect(() => { const go = event => setRoute(event.detail); window.addEventListener('navigate', go); return () => window.removeEventListener('navigate', go); }, []);
  return <ConversationProvider><div style={{position:'absolute', top:0, width:'100%'}}><Navbar /></div>
    {route === '/notificaciones' ? <main id="center" style={{paddingTop:76}}><NotificacionesPage /></main> : <main id="inbox"><ConversacionesPage /></main>}
    <section id="opportunity"><button onClick={() => setId(id + 1)}>Switch opportunity</button>
      <output aria-label="Opportunity identifier">{id}</output>
      <output aria-label="Close callbacks">{closed ? 'closed' : 'open'}</output>
      <output aria-label="Reported tab">{reportedTab}</output>
      <OpportunityActivity key={id} onTabChange={setReportedTab} onClose={() => setClosed(true)}>
        <button onClick={() => setActions(actions + 1)}>Existing activity action: {actions}</button>
      </OpportunityActivity>
    </section><RealOpportunityHarness /><ClientChatHarness /><div id="narrow-workspace" style={{ display: 'flex', width: 320, height: 420 }}><ChatWorkspace conversationId="demo-2" /></div></ConversationProvider>;
}
createRoot(document.getElementById('root')!).render(<Harness />);`);
  let webpack;
  try {
    const bundled = require('next/dist/compiled/webpack/webpack');
    webpack = bundled.webpack;
    if (typeof webpack !== 'function') throw new Error('webpack export is not a function');
  } catch (error) { throw new Error(`Installed bundler unavailable: ${error.message}`); }
  const compiler = webpack({ mode: 'development', devtool: false, entry: path.join(scratch, 'entry.tsx'),
    output: { path: scratch, filename: 'bundle.js' },
    resolve: { extensions: ['.tsx', '.ts', '.js'], modules: [path.join(root, 'node_modules')], alias: {
      'next/navigation$': path.join(scratch, 'navigation.tsx'), 'next/link$': path.join(scratch, 'link.tsx'),
      [path.join(root, 'lib/context/AuthContext')]: path.join(scratch, 'auth.tsx'),
      [path.join(root, 'lib/context/BreadcrumbContext')]: path.join(scratch, 'breadcrumb.tsx'),
      [path.join(root, 'lib/supabase/client')]: path.join(scratch, 'supabase.tsx'),
      [path.join(root, 'components/ui/feedback')]: path.join(scratch, 'feedback.tsx'),
    } },
    module: { rules: [
      { test: /\.module\.css$/, use: [path.join(scratch, 'style.cjs'), path.join(scratch, 'css.cjs')] },
      { test: /\.tsx?$/, include: [scratch, path.join(root, 'tests/fixtures'), path.join(root, 'app'), path.join(root, 'components'), path.join(root, 'lib')], use: path.join(scratch, 'loader.cjs') }] },
    // Installed React's browser entry also checks process.env beyond NODE_ENV.
    // Supply only a fixed synthetic environment, never the host environment.
    plugins: [new webpack.DefinePlugin({ 'process.env': JSON.stringify({ NODE_ENV: 'development' }) })],
    optimization: { minimize: false }, cache: false,
  });
  await new Promise((resolve, reject) => compiler.run((error, stats) => compiler.close(() => {
    if (error || stats.hasErrors()) reject(error ?? new Error(stats.toString({ all: false, errors: true })));
    else resolve();
  })));
  async function cssFiles(dir) {
    try {
      const entries = await readdir(dir, { withFileTypes: true });
      const groups = await Promise.all(entries.map(entry => entry.isDirectory() ? cssFiles(path.join(dir, entry.name)) : entry.name.endsWith('.css') ? [path.join(dir, entry.name)] : []));
      return groups.flat();
    } catch (error) { if (error.code === 'ENOENT') return []; throw error; }
  }
  const devCss = [...await cssFiles(path.join(root, '.next/dev/static/css')), ...await cssFiles(path.join(root, '.next/dev/static/chunks'))];
  const loadedCss = devCss.length ? devCss : [...await cssFiles(path.join(root, '.next/static/css')), ...await cssFiles(path.join(root, '.next/static/chunks'))];
  assert.ok(loadedCss.length, 'Actual compiled CSS required for visual evidence');
  // Compile the current CRM stylesheet so newly authored utilities are represented,
  // without requesting authenticated routes or relying on a stale dev CSS chunk.
  const postcss = require('postcss');
  const tailwind = require('@tailwindcss/postcss');
  const globals = path.join(root, 'app/globals.css');
  const css = (await postcss([tailwind()]).process(await readFile(globals, 'utf8'), { from: globals })).css;
  console.log(JSON.stringify({ loadedCss }));
  // Fonts/assets are deliberately not loaded; only already-built CSS may be served.
  const safeCss = css.replace(/@font-face\s*\{[^}]*\}/g, '') + isolatedFrameCss;
  const bundle = await readFile(path.join(scratch, 'bundle.js'));
  server = createServer((req, res) => {
    const asset = req.url === '/bundle.js' ? ['text/javascript', bundle]
      : req.url === '/style.css' ? ['text/css', safeCss]
      : req.url === '/' ? ['text/html', '<!doctype html><html lang="es"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><link rel="icon" href="data:,"><link rel="stylesheet" href="/style.css"></head><body><div id="root"></div><script src="/bundle.js"></script></body></html>'] : null;
    res.writeHead(asset ? 200 : 404, { 'Content-Type': `${asset?.[0] ?? 'text/plain'}; charset=utf-8` }); res.end(asset?.[1] ?? 'Not found');
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const origin = `http://127.0.0.1:${server.address().port}`;
  try { browser = await chromium.launch({ headless: true }); }
  catch (error) { throw new Error(`Installed Chromium unavailable (no install attempted): ${error.message}`); }
  const context = await browser.newContext({ viewport: { width: 1440, height: 1000 }, serviceWorkers: 'block' });
  await context.route('**/*', route => {
    const url = route.request().url();
    if (!url.startsWith(`${origin}/`)) { external.push(url); return route.abort(); }
    return route.continue();
  });
  page = await context.newPage();
  page.on('requestfailed', request => requestErrors.push({ url: request.url(), error: request.failure()?.errorText }));
  page.setDefaultTimeout(2000);
  page.on('pageerror', error => errors.push(error.stack ?? error.message));
  page.on('console', message => { if (message.type() === 'error') errors.push(message.text()); });
  await page.clock.install({ time: new Date('2026-11-03T12:00:00Z') });
  await page.goto(origin);
  const inbox = page.locator('#inbox'), opportunity = page.locator('#opportunity');
  const chatList = inbox.getByRole('region', { name: 'Chats', exact: true });
  const rows = chatList.locator('[data-conversation-list]');
  const camila = rows.getByRole('button', { name: /Camila Rojas/ });
  const contacts = ['Camila Rojas', 'Diego Muñoz', 'Valentina Soto', 'Pablo Torres'];
  // Visible flat list rows in order, as contact names.
  const listed = () => rows.evaluate((node, contacts) => [...node.querySelectorAll('li button')].map(button => contacts.find(name => button.textContent.includes(name))), contacts);
  const filters = chatList.getByRole('tablist', { name: 'Filtrar chats' });
  const filter = name => filters.getByRole('tab', { name, exact: true });
  /** Rows shown by the given filter tab; returns to "Todos" afterwards. */
  const filtered = async name => { await filter(name).click(); const shown = await listed(); await filter('Todos').click(); return shown; };
  // The Navbar no longer carries a notifications link (it lives in the Sidebar); the harness routes directly.
  const openNotificationCenter = () => page.evaluate(() => window.dispatchEvent(new CustomEvent('navigate', { detail: '/notificaciones' })));
  await expect(page.getByRole('navigation', { name: 'Ubicación' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Cuenta de Demo', exact: true })).toBeVisible();
  await expect(chatList.getByRole('heading', { name: 'Chats', level: 2 })).toBeVisible();
  await expect(chatList.getByText('Demo', { exact: true })).toBeVisible();
  await expect(camila).toContainText('1 sin leer · demo');
  assert.deepEqual(await listed(), ['Camila Rojas', 'Valentina Soto', 'Diego Muñoz', 'Pablo Torres'], 'Flat list ordered waiting, seller, assistant, closed');
  assert.deepEqual((await filters.getByRole('tab').allTextContents()).map(label => label.replace(/\s+/g, ' ').trim()), ['Todos', 'No leídos', 'Esperando 1', 'Míos']);
  await expect(filter('Todos')).toHaveAttribute('aria-selected', 'true');
  await expect(chatList.getByRole('heading', { level: 3 })).toHaveCount(0);
  await expect(chatList.getByRole('button', { name: /Ver chats cerrados/ })).toHaveCount(0);
  await expect(rows.getByRole('button', { name: /Pablo Torres/ })).toContainText('Cerrada · ');
  await expect(camila).toContainText('Esperando vendedor · ');
  await expect(camila).toContainText('hace 8 min');
  await expect(rows.getByRole('button', { name: /Valentina Soto/ })).toContainText('Tú: Quedo atento a tus comentarios.');
  await expect(rows.getByRole('button', { name: /Diego Muñoz/ })).toContainText('Asistente: Sí, cuéntame');
  await expect(inbox.getByText('Selecciona un chat de demostración', { exact: true })).toBeVisible();
  assert.deepEqual(await rows.evaluate(node => [getComputedStyle(node).scrollbarWidth, getComputedStyle(node, '::-webkit-scrollbar').width]), ['auto', '12px'], 'WhatsApp list must use the custom slim WebKit scrollbar');
  await expect(inbox.getByText('Nuevo cliente asignado a ti', { exact: true })).toHaveCount(0);
  await openNotificationCenter();
  const center = page.locator('#center');
  await expect(center.getByText('Cargando bandeja de entrada…')).toBeVisible();
  await expect(center.getByText('Nuevo cliente asignado a ti', {exact:true})).toBeVisible();
  await expect(center.getByText('Camila Rojas', {exact:true})).toBeVisible();
  await expect(center.getByRole('button', {name:'Marcar y limpiar todo'})).toBeDisabled();
  await center.screenshot({path:path.join(review, 'notification-center-loading.png'), animations:'disabled'});
  await page.evaluate(() => window.releaseFeed());
  await expect(center.getByText('Cargando bandeja de entrada…')).toHaveCount(0);
  await expect(center.getByText('Nuevo cliente asignado a ti', {exact:true})).toBeVisible();
  await expect(center.getByText('Bandeja principal al día', {exact:true})).toHaveCount(0);
  await expect(center.getByRole('button', {name:'Marcar y limpiar todo'})).toBeDisabled();
  await center.screenshot({path:path.join(review, 'notification-center-empty-feed.png'), animations:'disabled'});
  for (const [filter, visible] of [['Recordatorios y Tareas',true], ['Solo no leídas',true], ['Menciones (@)',false], ['Todos los avisos',true]]) {
    await center.getByRole('button', {name:/^Filtro/}).click();
    await center.getByRole('button', {name:filter,exact:true}).click();
    assert.equal(await center.getByText('Nuevo cliente asignado a ti', {exact:true}).count(), visible ? 1 : 0);
  }
  await center.getByPlaceholder('Buscar aviso…').fill('otra persona');
  await expect(center.getByText('Nuevo cliente asignado a ti', {exact:true})).toHaveCount(0);
  await center.getByPlaceholder('Buscar aviso…').fill('Camila');
  await center.getByRole('button', {name:/Otras/}).click();
  await expect(center.getByText('Nuevo cliente asignado a ti', {exact:true})).toHaveCount(0);
  await center.getByRole('button', {name:/Principal/}).click();
  await page.setViewportSize({width:390,height:844});
  await center.getByRole('button', {name:'Ver chat',exact:true}).focus();
  await page.keyboard.press('Enter');
  await expect(inbox.getByRole('region', {name:'Chat demo con Camila Rojas'})).toBeVisible();
  await expect(inbox.getByRole('heading', {name:'Chats',exact:true})).toBeHidden();
  await expect(inbox.getByText('1 MENSAJE NUEVO', {exact:true})).toBeVisible();
  await inbox.getByRole('button', {name:'Volver a la lista'}).click();
  await page.clock.fastForward(1000);
  await expect(inbox.getByRole('heading', {name:'Chats',exact:true})).toBeVisible();
  await camila.click();
  assert.deepEqual(await page.evaluate(() => window.dbWrites), []);
  await page.setViewportSize({width:1440,height:1000});
  let chat = inbox.getByRole('region', { name: 'Chat demo con Camila Rojas' });
  const composer = () => chat.getByRole('textbox', { name: 'Mensaje de demostración' });
  const banner = () => chat.getByRole('status').first();
  const header = () => chat.locator('header');
  await expect(camila).not.toContainText('sin leer');
  await expect(camila).toHaveAttribute('aria-pressed', 'true');
  console.log(`Initial accessibility tree:\n${await inbox.ariaSnapshot()}`);
  assert.equal(await inbox.getByRole('searchbox', { name: 'Buscar conversaciones' }).count(), 1);
  await expect(inbox.getByRole('searchbox', { name: 'Buscar conversaciones' })).toHaveAttribute('placeholder', 'Buscar nombre, teléfono o empresa');
  assert.equal(await inbox.locator(':scope > div > div.grid').evaluate(node => getComputedStyle(node).display), 'grid', 'Compiled utility CSS is active');
  // Header: contact, phone and opportunity code; card toggle and the options menu.
  await expect(header().getByRole('heading', { name: 'Camila Rojas', level: 2 })).toBeVisible();
  await expect(header()).toContainText('+56 9 5555 0101');
  await expect(header()).toContainText('DEMO-6056');
  const detailsToggle = header().getByRole('button', { name: 'Ficha del cliente', exact: true });
  await expect(detailsToggle).toHaveAttribute('aria-pressed', 'true');
  await expect(detailsToggle).toHaveAttribute('aria-controls', 'chat-customer-details');
  await expect(header().getByRole('button', { name: 'Opciones del chat', exact: true })).toContainText('Opciones');
  await expect(header().getByRole('button', { name: 'Tomar chat' })).toHaveCount(0);
  const card = inbox.locator('#chat-customer-details');
  await expect(card.getByRole('heading', { name: 'Ficha del cliente', level: 2 })).toBeVisible();
  await expect(card).toContainText('Constructora Los Robles');
  await expect(card.getByRole('heading', { name: 'El asistente capturó', level: 3 })).toBeVisible();
  await expect(card.getByRole('listitem').filter({ hasText: 'Entrega en Colina' })).toBeVisible();
  const measurements = await captureInitialLayout(page, review);
  // Thread: author labels and the unread divider already consumed.
  await expect(chat.getByText(/MENSAJE[S]? NUEVO[S]?/)).toHaveCount(0);
  const messages = chat.getByRole('list', { name: 'Mensajes de demostración' });
  await expect(messages.getByText('Cliente', { exact: true })).toHaveCount(2);
  await expect(messages.getByText('Asistente', { exact: true })).toHaveCount(1);
  await expect(messages.getByText('Derivado a Ventas · asignado a ti por turno', { exact: true })).toBeVisible();
  // Status banner: waiting → claim.
  await expect(composer()).toBeDisabled();
  await expect(banner()).toContainText(/^Camila te espera hace \d+ min\. Tómalo para responderle tú: el asistente se pausa 60 minutos\./);
  await banner().getByRole('button', { name: 'Tomar chat', exact: true }).click();
  await expect(composer()).toBeEnabled();
  await expect(banner()).toContainText('Estás atendiendo a Camila.');
  await expect(banner()).toContainText(/Si no respondes en 60:00, el asistente vuelve a tomar el chat\./);
  await expect(banner().getByRole('button', { name: 'Tomar chat' })).toHaveCount(0);
  await expect(chat.getByText(/MENSAJE[S]? NUEVO[S]?/)).toHaveCount(0);
  assert.deepEqual(await listed(), ['Camila Rojas', 'Valentina Soto', 'Diego Muñoz', 'Pablo Torres']);
  assert.deepEqual(await filtered('Míos'), ['Camila Rojas', 'Valentina Soto'], 'Claimed chat moves to "Míos"');
  await expect(filter('Esperando')).toBeVisible();
  assert.deepEqual(await filtered('Esperando'), []);
  const quick = chat.getByRole('group', { name: 'Acciones rápidas' });
  assert.deepEqual(await quick.getByRole('button').allTextContents(), ['Cotizar', 'Enviar ficha técnica', 'Agendar visita']);
  await quick.getByRole('button', { name: 'Cotizar', exact: true }).click();
  await expect(page.getByRole('dialog', { name: 'Crear cotización demo' })).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.getByRole('dialog', { name: 'Crear cotización demo' })).toHaveCount(0);
  await quick.getByRole('button', { name: 'Enviar ficha técnica', exact: true }).click();
  await expect(page.getByRole('dialog', { name: 'Enviar ficha técnica' })).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.getByRole('dialog', { name: 'Enviar ficha técnica' })).toHaveCount(0);
  await expect(composer()).toHaveValue('');
  await quick.getByRole('button', { name: 'Agendar visita', exact: true }).click();
  await expect(composer()).toHaveValue('Agendar visita a terreno');
  const before = await messages.getByRole('listitem').count();
  await chat.getByRole('button', { name: 'Enviar', exact: true }).click();
  await expect(messages.getByRole('listitem')).toHaveCount(before + 1);
  await expect(messages.getByRole('listitem').last()).toContainText('Tú');
  await expect(messages.getByRole('listitem').last()).toContainText('Agendar visita a terreno');
  await expect(composer()).toHaveValue('');
  await expect(camila).toContainText('Tú: Agendar visita a terreno');
  // Options menu: release, then history.
  const options = header().getByRole('button', { name: 'Opciones del chat', exact: true });
  await options.click();
  assert.deepEqual(await chat.getByRole('menuitem').allTextContents(), ['Devolver al asistente', 'Cerrar', 'Historial']);
  await chat.getByRole('menuitem', { name: 'Devolver al asistente', exact: true }).click();
  await expect(composer()).toBeDisabled();
  await expect(banner()).toContainText('Camila está con el asistente. Tómalo si quieres responderle tú');
  await expect(banner().getByRole('button', { name: 'Tomar chat', exact: true })).toBeVisible();
  await options.click();
  assert.deepEqual(await chat.getByRole('menuitem').allTextContents(), ['Cerrar', 'Historial']);
  await chat.getByRole('menuitem', { name: 'Historial', exact: true }).click();
  await expect(chat.getByRole('region', { name: 'Historial del sistema' })).toBeVisible();
  await expect(chat.getByText('Devolviste la conversación al asistente', { exact: true })).toBeVisible();
  await chat.getByRole('button', { name: 'Volver al chat', exact: true }).click();
  await expect(chat.getByRole('region', { name: 'Historial del sistema' })).toHaveCount(0);
  // Customer card: opportunity summary.
  await card.getByRole('button', { name: 'Abrir oportunidad', exact: true }).click();
  await expect(card.getByRole('button', { name: 'Abrir oportunidad', exact: true })).toHaveAttribute('aria-expanded', 'true');
  await expect(card.getByRole('region', { name: 'Resumen de oportunidad demo' })).toContainText('No corresponde a una venta del CRM.');
  await expect(card.getByText('Demo · ficha sin vínculo real', { exact: true })).toBeVisible();
  // Closing the card on a three-pane page keeps list | chat side by side.
  await card.getByRole('button', { name: 'Cerrar ficha del cliente', exact: true }).click();
  await expect(card).toHaveCount(0);
  await expect(detailsToggle).toHaveAttribute('aria-pressed', 'false');
  await expect(chatList).toBeVisible();
  await expect(chat).toBeVisible();
  assert.equal(await inbox.locator('a[href]').count(), 0, 'Demo has no real CRM links');
  await expect(inbox.getByText('Nuevo cliente asignado a ti', { exact: true })).toHaveCount(0);
  // Flat list after release, filters and search combined with a filter.
  assert.deepEqual(await listed(), ['Valentina Soto', 'Camila Rojas', 'Diego Muñoz', 'Pablo Torres']);
  assert.deepEqual(await filtered('Míos'), ['Valentina Soto']);
  assert.deepEqual(await filtered('No leídos'), []);
  await expect(rows.getByRole('button', { name: /Pablo Torres/ })).toBeVisible();
  const search = inbox.getByRole('searchbox', { name: 'Buscar conversaciones' });
  await search.fill('Obras del Valle');
  assert.deepEqual(await listed(), ['Diego Muñoz']);
  await filter('Míos').click();
  assert.deepEqual(await listed(), []);
  await expect(inbox.getByText('Sin conversaciones', { exact: true })).toBeVisible();
  await filter('Todos').click();
  await search.fill('Torres');
  assert.deepEqual(await listed(), ['Pablo Torres']);
  await expect(rows.getByRole('button', { name: /Pablo Torres/ })).toContainText('Cerrada · ');
  await search.fill('no matching demo');
  await expect(inbox.getByText('Sin conversaciones', { exact: true })).toBeVisible();
  await search.fill('');
  // Seller chat: author labels, delivery ticks and the takeover deadline.
  await rows.getByRole('button', { name: /Valentina Soto/ }).click();
  chat = inbox.getByRole('region', { name: 'Chat demo con Valentina Soto' });
  for (const label of ['Tú · desde el teléfono', 'Archivo de demostración', 'Tú', 'Cliente', 'Vista de ejemplo · archivo no disponible para descargar']) await expect(chat.getByText(label, { exact: true })).toBeVisible();
  await expect(chat.getByLabel('Leído').first()).toBeVisible();
  await expect(chat.getByLabel('Enviado', { exact: true })).toBeVisible();
  await expect(banner()).toContainText('Estás atendiendo a Valentina.');
  await expect(banner().getByRole('button', { name: 'Devolver al asistente', exact: true })).toBeVisible();
  await page.clock.fastForward(55 * 60000);
  await expect(inbox.getByText('Tu plazo vence en 5 min', { exact: true })).toBeVisible();
  await expect(composer()).toBeEnabled();
  await expect(banner()).toContainText(/Si no respondes en [0-4]:\d{2},/);
  const warning = inbox.locator('[aria-live="polite"] > div').filter({ hasText: 'Tu plazo vence en 5 min' });
  await warning.getByRole('button', { name: 'Más tarde' }).click();
  await expect(warning).toHaveCount(0);
  await page.clock.fastForward(5 * 60000);
  await expect(inbox.getByText('El asistente retomó una conversación', { exact: true })).toBeVisible();
  await expect(composer()).toBeDisabled();
  await expect(chat.getByText('Plazo vencido · el asistente retomó', { exact: true })).toBeVisible();
  await expect(banner()).toContainText('Valentina está con el asistente.');
  await chat.getByRole('button', { name: 'Opciones del chat', exact: true }).click();
  await chat.getByRole('menuitem', { name: 'Cerrar', exact: true }).click();
  await expect(banner()).toHaveText('Conversación cerrada. Si el cliente vuelve a escribir, se reabre con el asistente.');
  await expect(chat.getByRole('button', { name: 'Tomar chat', exact: true })).toHaveCount(0);
  await expect(composer()).toBeDisabled();
  assert.deepEqual(await listed(), ['Camila Rojas', 'Diego Muñoz', 'Valentina Soto', 'Pablo Torres'], 'Closed chat moves below open chats, keeping input order among closed');
  await expect(rows.getByRole('button', { name: /Valentina Soto/ })).toContainText('Cerrada · ');
  await chat.getByRole('button', { name: 'Opciones del chat', exact: true }).click();
  assert.deepEqual(await chat.getByRole('menuitem').allTextContents(), ['Historial']);
  await page.keyboard.press('Escape');
  await expect(opportunity.getByRole('tab', { name: 'Actividad', exact: true })).toHaveAttribute('aria-selected', 'true');
  await opportunity.getByRole('button', { name: 'Existing activity action: 0', exact: true }).click();
  await expect(opportunity.getByRole('tab', { name: 'WhatsApp 0', exact: true })).toContainText('0');
  // The host hides its internal-comment box outside Actividad: it must hear about both tabs.
  await expect(opportunity.getByLabel('Reported tab')).toHaveText('activity');
  await opportunity.getByRole('tab', { name: 'WhatsApp 0', exact: true }).click();
  await expect(opportunity.getByLabel('Reported tab')).toHaveText('whatsapp');
  await expect(opportunity.getByText('No hay un chat de WhatsApp vinculado', { exact: true })).toBeVisible();
  await expect(opportunity.getByRole('region', { name: /Chat demo/ })).toHaveCount(0);
  await opportunity.getByRole('button', { name: 'Ver conversación demo sin vincular', exact: true }).click();
  await expect(opportunity.getByRole('tab', { name: 'WhatsApp · demo 0', exact: true })).toHaveAttribute('aria-selected', 'true');
  await expect(opportunity.getByText('Conversación ficticia de Camila · sin vínculo con esta venta', { exact: true })).toBeVisible();
  const embedded = opportunity.getByRole('region', { name: 'Chat demo con Camila Rojas' });
  await expect(embedded).toBeVisible();
  // Hosts without a customer card get no card toggle.
  await expect(embedded.getByRole('button', { name: 'Ficha del cliente' })).toHaveCount(0);
  await expect(embedded.getByRole('group', { name: 'Acciones rápidas' })).toBeVisible();
  await opportunity.getByRole('button', { name: 'Cerrar oportunidad', exact: true }).click();
  await expect(opportunity.getByLabel('Close callbacks')).toHaveText('closed');
  await opportunity.getByRole('button', { name: 'Switch opportunity', exact: true }).click();
  await expect(opportunity.getByLabel('Opportunity identifier')).toHaveText('2');
  await expect(opportunity.getByRole('tab', { name: 'Actividad', exact: true })).toHaveAttribute('aria-selected', 'true');
  await expect(opportunity.getByLabel('Reported tab')).toHaveText('activity');
  await opportunity.getByRole('button', { name: 'Existing activity action: 1', exact: true }).click();
  await expect(opportunity.getByRole('button', { name: 'Existing activity action: 2', exact: true })).toBeVisible();
  await expect(opportunity.getByRole('tab', { name: 'WhatsApp 0', exact: true })).toContainText('0');
  await opportunity.getByRole('tab', { name: 'WhatsApp 0', exact: true }).click();
  await expect(opportunity.getByText('No hay un chat de WhatsApp vinculado', { exact: true })).toBeVisible();
  // Real opportunity: history is independent of an initial/transient ownership failure.
  const real = page.locator('#real-opportunity');
  await real.getByRole('tab', { name: 'WhatsApp 0', exact: true }).click();
  await expect(real.getByRole('alert')).toHaveText('No se pudo cargar el estado del chat.');
  await expect(real.getByRole('list', { name: 'Historial de WhatsApp' })).toBeVisible();
  await expect(real.getByRole('button', { name: 'Ver conversación demo sin vincular' })).toHaveCount(0);
  await real.getByRole('button', { name: 'Toggle ownership error' }).click();
  await expect(real.getByRole('button', { name: 'Tomar chat', exact: true })).toBeVisible();
  await expect(real.getByRole('alert')).toHaveCount(0);
  for (const width of [640, 320]) {
    if (width === 320) await real.getByRole('button', { name: 'Resize real chat' }).click();
    const panel = real.getByRole('region', { name: 'Chat de WhatsApp · Cliente Real de Prueba', exact: true });
    await expect(panel.getByRole('heading', { name: 'Cliente Real de Prueba' })).toBeVisible();
    await expect(panel.locator('header')).toContainText('OP-4242');
    assert.deepEqual(await panel.getByRole('heading').evaluateAll(nodes => nodes.filter(n => !n.classList.contains('sr-only')).map(n => n.textContent)), ['Cliente Real de Prueba']);
    // ResizeObserver settles on the next frame after the responsive strip reflows.
    await expect.poll(() => panel.getByRole('region', { name: 'Mensajes de WhatsApp', exact: true }).evaluate(node => node.scrollHeight - node.scrollTop - node.clientHeight)).toBeLessThan(2);
    const geometry = await panel.evaluate(node => {
      const scroll = node.querySelector('[aria-label="Mensajes de WhatsApp"]');
      return { width: node.clientWidth, scrollWidth: node.scrollWidth, threadHeight: scroll.clientHeight, range: scroll.scrollHeight - scroll.clientHeight, bottom: scroll.scrollHeight - scroll.scrollTop - scroll.clientHeight, wallpaper: getComputedStyle(scroll).backgroundImage };
    });
    assert.ok(geometry.scrollWidth <= geometry.width && geometry.threadHeight >= 128 && geometry.range > 0 && geometry.bottom < 2 && geometry.wallpaper.includes('radial-gradient'), JSON.stringify(geometry));
    await panel.screenshot({ path: path.join(review, `real-chat-${width}.png`) });
    console.log(JSON.stringify({ realOpportunity: { width, ...geometry } }));
  }
  const realScroll = real.getByRole('region', { name: 'Mensajes de WhatsApp', exact: true });
  await realScroll.evaluate(node => { node.scrollTop = 100; node.dispatchEvent(new Event('scroll', { bubbles: true })); });
  await real.getByRole('button', { name: 'Toggle ownership error' }).click();
  await expect(real.getByRole('alert')).toBeVisible();
  assert.equal(await realScroll.evaluate(node => node.scrollTop), 100, 'Feedback resizing must not move a reader away from older messages');
  await realScroll.focus();
  await page.keyboard.press('Home');
  await expect(realScroll).toBeFocused();
  await expect(real.getByRole('list', { name: 'Historial de WhatsApp' })).toBeVisible();
  await real.getByRole('button', { name: 'Unlink fixture' }).click();
  await expect(real.getByRole('button', { name: 'Ver conversación demo sin vincular' })).toBeVisible();
  await expect(real.locator('header')).toHaveCount(0);
  // Another sale of the same client: the client's chat, writable and with take/release, under the record name.
  const clientChat = page.locator('#client-chat');
  await clientChat.getByRole('tab', { name: 'WhatsApp 0', exact: true }).click();
  const clientPanel = clientChat.getByRole('region', { name: 'Chat de WhatsApp · Cliente de la Ficha', exact: true });
  await expect(clientPanel.getByRole('heading', { name: 'Cliente de la Ficha' })).toBeVisible();
  await expect(clientPanel.getByRole('status').filter({ hasText: 'Este chat atiende la venta OP-1001.' })).toBeVisible();
  await expect(clientPanel.getByRole('button', { name: 'Tomar chat', exact: true })).toBeVisible();
  await expect(clientPanel.getByRole('textbox', { name: 'Mensaje de WhatsApp' })).toBeVisible();
  await expect(clientChat.getByText('+56900000001')).toHaveCount(0);
  await expect(clientChat.getByRole('button', { name: 'Ver conversación demo sin vincular' })).toHaveCount(0);
  const sharedFailures = [];
  for (const width of [320, 400]) {
    const narrow = page.locator('#narrow-workspace');
    await narrow.evaluate((element, width) => { element.style.width = `${width}px`; }, width);
    const geometry = await narrow.evaluate(element => {
      const chat = element.firstElementChild, form = chat.querySelector('form');
      const messages = chat.querySelector('ol').parentElement;
      return { width: chat.clientWidth, scrollWidth: chat.scrollWidth, messages: messages.clientHeight, bottom: form.getBoundingClientRect().bottom - element.getBoundingClientRect().top };
    });
    if (!(geometry.scrollWidth <= geometry.width && geometry.messages >= 130 && geometry.bottom <= 420)) sharedFailures.push({ width, ...geometry });
    await narrow.screenshot({ path: path.join(review, `after-shared-${width}.png`) });
    console.log(JSON.stringify({ sharedWorkspace: { width, ...geometry } }));
  }
  await camila.click();
  await assertMobileNavigation(page);
  // Exercise the actual overflow surfaces, not a fabricated scroll fixture.
  await page.setViewportSize({width:390,height:500});
  const vertical = inbox.getByRole('region', {name:'Chat demo con Camila Rojas'});
  const scroll = vertical.getByRole('list', {name:'Mensajes de demostración'}).locator('..');
  const rail = vertical.getByRole('group', {name:'Acciones rápidas'});
  for (const [surface, axis] of [[scroll, 'vertical'], [rail, 'horizontal']]) {
    const evidence = await surface.evaluate((node, axis) => {
      const style = getComputedStyle(node);
      const vertical = axis === 'vertical';
      const range = vertical ? node.scrollHeight - node.clientHeight : node.scrollWidth - node.clientWidth;
      node.scrollTo({top:0,left:0,behavior:'instant'});
      const before = vertical ? node.scrollTop : node.scrollLeft;
      node.scrollTo({top:vertical ? range : 0,left:vertical ? 0 : range,behavior:'instant'});
      return {range, before, after:vertical ? node.scrollTop : node.scrollLeft, width:style.scrollbarWidth,
        overflow:vertical ? style.overflowY : style.overflowX, display:getComputedStyle(node, '::-webkit-scrollbar').display};
    }, axis);
    assert.ok(evidence.range > 0 && evidence.after > evidence.before, JSON.stringify({axis,...evidence}));
    assert.equal(evidence.width, 'thin');
    assert.equal(evidence.overflow, 'auto');
    assert.notEqual(evidence.display, 'none');
    console.log(JSON.stringify({scrollbar:{axis,...evidence}}));
  }
  await inbox.screenshot({path:path.join(review, 'inbox-scrollbars.png'), animations:'disabled'});
  await page.emulateMedia({forcedColors:'active'});
  for (const surface of [scroll, rail]) {
    const computed = await surface.evaluate(node => ({color:getComputedStyle(node).scrollbarColor, width:getComputedStyle(node).scrollbarWidth, display:getComputedStyle(node,'::-webkit-scrollbar').display}));
    assert.equal(computed.color, 'auto');
    assert.notEqual(computed.width, 'none');
    assert.notEqual(computed.display, 'none');
    console.log(JSON.stringify({forcedColors:computed}));
  }
  await inbox.screenshot({path:path.join(review, 'inbox-forced-colors.png'), animations:'disabled'});
  await page.emulateMedia({forcedColors:'none'});
  await openNotificationCenter();
  await expect(center.getByRole('list', {name:'Asignaciones WhatsApp de demostración'}).getByRole('listitem')).toHaveCount(0);
  assert.deepEqual(await page.evaluate(() => ({writes:window.dbWrites,count:window.realCount})), {writes:[],count:2});
  // Reload resets only the in-memory mock; discard the exact assignment independently.
  await page.reload();
  await expect(camila).toContainText('1 sin leer · demo');
  await openNotificationCenter();
  await expect(center.getByText('Camila Rojas', {exact:true})).toBeVisible();
  await center.getByRole('button', {name:'Descartar asignación demo de Camila Rojas',exact:true}).click();
  await expect(center.getByRole('list', {name:'Asignaciones WhatsApp de demostración'}).getByRole('listitem')).toHaveCount(0);
  await page.evaluate(() => window.releaseFeed());
  await expect(center.getByText('Bandeja principal al día', {exact:true})).toBeVisible();
  await expect(center.getByRole('button', {name:'Marcar y limpiar todo'})).toBeDisabled();
  assert.deepEqual(await page.evaluate(() => ({writes:window.dbWrites,count:window.realCount,feed:window.realFeed})), {writes:[],count:2,feed:[]});
  // Geometry last, so every behavior check above still runs when a viewport fails.
  console.log('Behavior assertions passed; checking captured layout');
  assertLayout(measurements);
  assert.deepEqual(sharedFailures, [], 'Shared workspace (Ventas host, 420px tall) must keep 130px of messages without overflow');
  assert.deepEqual(errors, [], 'No browser errors');
  assert.deepEqual(external, [], 'No requests outside isolated harness');
  assert.deepEqual(requestErrors, [], 'No failed isolated requests');
  completed = true;
});
