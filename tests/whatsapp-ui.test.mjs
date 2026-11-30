import { test } from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { existsSync, readFileSync } from 'node:fs';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { expect } from '@playwright/test';
import { chromium } from 'playwright';
import ts from 'typescript';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';

// Use the installed TypeScript compiler; no new runner/dependency or generated files.
registerHooks({
  resolve(specifier, context, next) {
    if (specifier === 'next/link') return next('next/link.js', context);
    if (specifier.startsWith('.') && context.parentURL) {
      const url = new URL(specifier, context.parentURL);
      if (!/\.[a-z]+$/i.test(url.pathname)) {
        for (const extension of ['.tsx', '.ts']) {
          if (existsSync(new URL(url.href + extension))) return next(url.href + extension, context);
        }
      }
    }
    return next(specifier, context);
  },
  load(url, context, next) {
    // SSR tests do not measure styles; the browser harness compiles the real module.
    if (url.endsWith('.module.css')) return {format:'module', shortCircuit:true, source:'export default {scope:"ssr-scroll-scope",thread:"ssr-thread"};'};
    if (/\.tsx?$/.test(url) && !url.includes('/node_modules/')) {
      return { format: 'module', shortCircuit: true, source: ts.transpileModule(readFileSync(new URL(url), 'utf8'), { compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 } }).outputText };
    }
    return next(url, context);
  },
});

const { ChatThread, ChatComposer, ChatHeader, ChatStatusBanner, ContactAvatar } = await import('../components/whatsapp/ChatPrimitives.tsx');
const { createMockRepository } = await import('../lib/whatsapp/repository.ts');
const now = 1800000000000;
const repository = createMockRepository(now);
const render = (component, props) => renderToStaticMarkup(React.createElement(component, props));
const text = html => html.replace(/<[^>]+>/g, '').replace(/&quot;/g, '"');
const attrsOf = (html, pattern) => (html.match(pattern) ?? [])[0] ?? '';

test('S3c: the real customer card and create dialog, including a retry after reload', { timeout: 30000 }, async t => {
  const require = createRequire(import.meta.url);
  const root = path.resolve(import.meta.dirname, '..');
  const scratch = await mkdtemp(path.join(tmpdir(), 'whatsapp-opportunity-ui-'));
  let browser;
  t.after(async () => { try { await browser?.close(); } finally { await rm(scratch, { recursive: true, force: true }); } });
  // Same isolated webpack + Chromium infrastructure as the inbox tests. Stub only auth/transport.
  const loader = path.join(scratch, 'loader.cjs');
  await writeFile(loader, `const ts = require(${JSON.stringify(require.resolve('typescript'))});
module.exports = function(source) {
  if (this.resourcePath.endsWith('.module.css')) return 'export default {}';
  return ts.transpileModule(source, { compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 } }).outputText;
};`);
  const entry = path.join(scratch, 'entry.tsx');
  await writeFile(entry, `import { createRoot } from 'react-dom/client';
import { RealConversations } from ${JSON.stringify(path.join(root, 'components/whatsapp/RealConversations'))};
export const createClient = () => ({
  async rpc(name) {
    if (name === 'whatsapp_contact_inbox') return { data: await (await fetch('/fixture')).json(), error: null };
    if (name === 'whatsapp_contact_inbox_chat_state') return { data: { owner: 'bot', can_take: true, can_release: false, last_command: null }, error: null };
    if (name === 'whatsapp_contact_history') return { data: [], error: null };
    return { data: name.endsWith('_messages') ? [] : null, error: null };
  },
  from: () => ({ select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: null }) }) }) }),
  channel: () => ({ on() { return this; }, subscribe() { return this; } }), removeChannel() {},
});
export const useAuth = () => ({ currentUser: { nombre: 'Vendedora', rol: 'user', activo: true }, hasPermission: () => true });
createRoot(document.getElementById('inbox')).render(<RealConversations onDemo={() => {}} requested="wa-eligible" />);`);
  const { webpack } = require('next/dist/compiled/webpack/webpack');
  const compiler = webpack({ mode: 'development', devtool: false, entry, output: { path: scratch, filename: 'inbox.js' },
    resolve: { extensions: ['.tsx', '.ts', '.js'], modules: [path.join(root, 'node_modules')], alias: {
      [path.join(root, 'lib/supabase/client')]: entry, [path.join(root, 'lib/context/AuthContext')]: entry,
    } }, module: { rules: [{ test: /\.tsx?$|\.module\.css$/, exclude: /node_modules/, use: loader }] },
    plugins: [new webpack.DefinePlugin({ 'process.env': JSON.stringify({ NODE_ENV: 'development' }) })], cache: false,
  });
  await new Promise((resolve, reject) => compiler.run((error, stats) => compiler.close(() => {
    if (error || stats.hasErrors()) reject(error ?? new Error(stats.toString({ all: false, errors: true })));
    else resolve();
  })));
  const bundle = await readFile(path.join(scratch, 'inbox.js'));
  const base = { opportunity_id: null, code: null, title: null, contact_name: 'Ana Elegible', conversation_id: 'wa-eligible',
    phone: '+56966660002', assigned_name: null, lost: false, owner: 'bot', holder_name: null, last_message: null, handoff: null };
  const op = '00000000-0000-4000-8000-000000000001';
  const notice = (status, http_status, error_code = null) => ({ status, http_status, error_code });
  const rows = [{ ...base, opportunity_link: { can_create: true, notice: null } },
    { ...base, contact_name: 'Carla Legacy', conversation_id: 'wa-legacy' },
    { ...base, opportunity_id: 'other', code: 'OP-22', contact_name: 'Elena Activa', conversation_id: 'wa-active', opportunity_link: { can_create: false, notice: null } }];
  const posts = [], errors = [];
  t.after(() => assert.deepEqual(errors, [], 'No browser runtime errors'));
  let resendResult = 'nothing_to_resend';
  browser = await chromium.launch({ headless: true });
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  page.on('pageerror', error => errors.push(error.message));
  page.on('console', message => { if (message.type() === 'error' && !message.text().includes('409')) errors.push(message.text()); });
  await page.route('**/*', async route => {
    switch (new URL(route.request().url()).pathname) {
      case '/': return route.fulfill({ contentType: 'text/html', body: '<!doctype html><meta charset="utf-8"><main id="inbox"></main><script src="/inbox.js"></script>' });
      case '/inbox.js': return route.fulfill({ contentType: 'text/javascript', body: bundle });
      case '/fixture': return route.fulfill({ json: rows.map(row => {
        if (!row.opportunity_link) return { kind: 'legacy', legacy: row };
        const { conversation_id, opportunity_id, contact_name, phone, owner, holder_name, last_message } = row;
        return { kind: 'contact', contact_id: `contact-${conversation_id}`, contact_name, phone, owner, holder_name, last_message,
          state: 'qualifying', progress: 25, stage: null, last_inbound_at: null, episode_ids: [conversation_id],
          contexts: opportunity_id ? [row] : [], context: opportunity_id ? { conversation_id, opportunity_id } : null,
          handoffs: [], opportunity_link: { can_create: row.opportunity_link.can_create } };
      }) });
      case '/api/integrations/whatsapp/contact-opportunity': {
        const body = route.request().postDataJSON();
        posts.push(body);
        if (body.action === 'create') {
          rows[0] = { ...rows[0], opportunity_id: op, code: 'OP-1', title: body.title, opportunity_link: { can_create: false, notice: notice('retryable', 503, 'unavailable') } };
          return route.fulfill({ json: { opportunity_id: op, code: 'OP-1', notice: rows[0].opportunity_link.notice } });
        }
        if (resendResult === 'nothing_to_resend') return route.fulfill({ status: 409, json: { error: resendResult } });
        rows[0].opportunity_link.notice = notice('applied', 200);
        return route.fulfill({ json: { opportunity_id: op, notice: rows[0].opportunity_link.notice } });
      }
      default: return route.abort();
    }
  });
  await page.goto('http://inbox.test/');
  const check = expect.configure({ timeout: 3000 });
  const card = page.getByRole('region', { name: 'Ficha del cliente' });
  const create = card.getByRole('button', { name: 'Crear oportunidad' });
  const openCard = () => check(card).toBeVisible(); // The wide inbox opens the card by default.
  await openCard();
  for (const name of ['Carla Legacy', 'Elena Activa']) {
    await page.getByRole('button', { name: new RegExp(name) }).click();
    await check(card.getByText(name)).toBeVisible();
    await check(create).toHaveCount(0);
  }
  await page.getByRole('button', { name: /Ana Elegible/ }).click();
  await check(card.getByText('Sin oportunidad en el CRM')).toBeVisible();
  await create.click();
  const dialog = page.getByRole('dialog', { name: 'Crear oportunidad' });
  await check(dialog.getByText('Ana Elegible')).toBeVisible();
  await check(dialog.getByText(base.phone)).toBeVisible();
  await check(dialog.getByLabel('Tipo de venta')).toHaveValue('Instalación');
  await check(dialog.getByLabel('Sólo material o instalación')).toHaveValue('instalacion');
  await dialog.getByLabel('Título de la oportunidad').fill('Ventanal');
  await dialog.getByLabel('Fecha límite de término del trabajo').fill('2026-12-15');
  await dialog.getByRole('button', { name: 'Crear oportunidad' }).click();
  await check(card.getByText('Ventanal')).toBeVisible();
  await page.reload();
  await openCard();
  const retry = card.getByRole('button', { name: 'Reintentar aviso' });
  await check(retry).toBeVisible();
  await retry.click();
  await check(card.getByText('No hay un aviso pendiente para reenviar.', { exact: false })).toBeVisible();
  await check(card.getByText('El asistente fue avisado.', { exact: false })).toHaveCount(0);
  resendResult = 'applied';
  await retry.click();
  await check(card.getByText('Oportunidad creada. El asistente fue avisado.', { exact: true })).toBeVisible();
  await check(retry).toHaveCount(0);
  rows[0].opportunity_link.notice = notice('rejected', 409, 'identity_conflict');
  await page.reload();
  await openCard();
  await check(card.getByText('Oportunidad creada, pero el asistente rechazó el aviso (identity_conflict).', { exact: true })).toBeVisible();
  await check(card.getByText('El asistente fue avisado.', { exact: false })).toHaveCount(0);
  await check(retry).toHaveCount(0);
  assert.deepEqual(posts, [
    { action: 'create', conversation_id: 'wa-eligible', title: 'Ventanal', sale_type: 'Instalación', modality: 'instalacion', due_date: '2026-12-15' },
    { action: 'resend', opportunity_id: op }, { action: 'resend', opportunity_id: op },
  ]);
});

test('thread labels every author and keeps the file placeholder and delivery without a fake download', () => {
  const html = render(ChatThread, { messages: repository.get('demo-3').messages });
  for (const label of ['>Cliente<', '>Tú · desde el teléfono<', '>Tú<', '>Archivo de demostración<', '340 KB', '▤ ', 'Vista de ejemplo · archivo no disponible para descargar', 'aria-label="Leído"', 'aria-label="Enviado"', 'aria-label="Mensajes de demostración"']) assert.ok(html.includes(label), label);
  for (const old of ['Vendedor desde el CRM', 'Enviado desde el teléfono']) assert.ok(!html.includes(old), old);
  assert.equal(html.match(/<time /g).length, repository.get('demo-3').messages.length, 'One <time> per message');
  assert.ok(!html.includes('download='));
  assert.ok(!html.includes('<a '));
  const assistant = render(ChatThread, { messages: repository.get('demo-2').messages });
  assert.ok(assistant.includes('>Asistente<'));
  assert.match(assistant, /bg-accent-soft[^"]*"[^>]*>Sí, cuéntame/, 'Assistant bubble uses the soft accent tone');
  const events = render(ChatThread, { messages: repository.get('demo-1').messages });
  assert.match(events, /rounded-full[^"]*bg-info-soft[^"]*text-info[^"]*">Derivado a Ventas/, 'Handoff events are info pills');
});

test('unread divider remains anchored to captured message after repository markRead', () => {
  const chat = repository.get('demo-1');
  const anchor = chat.messages.filter(message => message.kind === 'customer').at(-1).id;
  repository.markRead(chat.id);
  const html = render(ChatThread, { messages: repository.get(chat.id).messages, unreadAt: anchor, unreadCount: 1 });
  assert.ok(html.includes('1 MENSAJE NUEVO'));
  assert.ok(html.indexOf('1 MENSAJE NUEVO') < html.indexOf('Son 120'));
  assert.equal(repository.get(chat.id).unread, 0);
});

test('composer offers labeled quick actions, a pill textbox and a round send button', () => {
  const locked = render(ChatComposer, { locked: true, onSend: () => true });
  assert.ok(locked.includes('role="group" aria-label="Acciones rápidas"'));
  assert.ok(locked.includes('placeholder="Toma el chat para escribir"'));
  assert.match(attrsOf(locked, /<textarea[^>]*>/), /disabled=""/);
  assert.match(attrsOf(locked, /<button[^>]*aria-label="Enviar"[^>]*>/), /disabled=""/);
  assert.match(attrsOf(locked, /<button(?:(?!<button)[\s\S])*?Agendar visita<\/span>/), /disabled=""/, 'Agendar visita needs a claimed chat');
  assert.match(attrsOf(locked, /<button(?:(?!<button)[\s\S])*?Cotizar<\/span>/), /disabled=""/, 'Cotizar needs a handler');
  const seller = render(ChatComposer, { locked: false, onSend: () => true, onCreateQuote: () => {}, onSelectDatasheet: () => {} });
  for (const [label, tone] of [['Cotizar', 'info'], ['Enviar ficha técnica', 'violet'], ['Agendar visita', 'success']]) {
    const button = attrsOf(seller, new RegExp(`<button(?:(?!<button)[\\s\\S])*?${label}</span>`));
    assert.ok(button, label);
    assert.ok(button.includes(`bg-${tone}-soft`) && button.includes(`text-${tone}`), `${label} uses the ${tone} tone`);
    assert.ok(!button.includes('disabled=""'), label);
  }
  assert.ok(seller.includes('placeholder="Escribe tu respuesta…"'));
  assert.ok(seller.includes('Mensaje de demostración'));
  assert.match(attrsOf(seller, /<button[^>]*aria-label="Enviar"[^>]*>/), /rounded-full[^"]*bg-accent/);
  for (const textValue of ['Se envía por WhatsApp desde el número de Hormiglass', 'Demo: no se envían mensajes reales.']) assert.ok(seller.includes(textValue), textValue);
  assert.ok(!seller.includes('disabled=""'));
  for (const old of ['Atajos comerciales', 'Crear cotización', 'Agendar visita a terreno<', 'Enviar demo', 'Toma la conversación para responder al cliente.']) assert.ok(!seller.includes(old) && !locked.includes(old), old);
});

test('opportunity integration preserves Activity by default and never invents captured real data', async () => {
  const { OpportunityActivity, UnlinkedChat, CapturedDataPending } = await import('../components/whatsapp/OpportunityActivity.tsx');
  const { ConversationProvider } = await import('../lib/whatsapp/store.tsx');
  const html = renderToStaticMarkup(React.createElement(ConversationProvider, null, React.createElement(OpportunityActivity, { onClose: () => {} }, React.createElement('p', null, 'Actividad existente y compositor'))));
  assert.ok(html.includes('Actividad existente y compositor'));
  assert.ok(html.includes('WhatsApp'));
  assert.ok(html.includes('aria-selected="true"'));
  const empty = render(UnlinkedChat, { onDemo: () => {} });
  assert.ok(empty.includes('No hay un chat de WhatsApp vinculado'));
  assert.ok(empty.includes('Ver conversación demo sin vincular'));
  const captured = render(CapturedDataPending, {});
  assert.ok(captured.includes('Datos capturados por el asistente'));
  assert.ok(captured.includes('no hay datos del asistente disponibles'));
  assert.ok(!captured.includes('Camila'));
});

test('header is an accent bar with identity, optional customer card toggle and the Opciones menu', () => {
  const chat = repository.get('demo-1');
  const html = render(ChatHeader, { chat, onAction: () => {}, onHistory: () => {} });
  assert.match(attrsOf(html, /<header[^>]*>/), /bg-accent-soft[^"]*text-ink/);
  for (const label of ['<h2', 'Camila Rojas', '+56 9 5555 0101', 'DEMO-6056', '>Opciones<', 'aria-label="Opciones del chat"']) assert.ok(html.includes(label), label);
  for (const absent of ['Tomar chat', 'Tomar conversación', 'Ficha del cliente', 'Esperando vendedor']) assert.ok(!html.includes(absent), absent);
  for (const detailsOpen of [false, true]) {
    const toggle = attrsOf(render(ChatHeader, { chat, onAction: () => {}, onHistory: () => {}, detailsOpen, onToggleDetails: () => {} }), /<button[^>]*aria-controls="chat-customer-details"[^>]*>/);
    assert.ok(toggle.includes(`aria-pressed="${detailsOpen}"`), `aria-pressed=${detailsOpen}`);
  }
  assert.ok(render(ChatHeader, { chat, onAction: () => {}, onHistory: () => {}, onToggleDetails: () => {} }).includes('Ficha del cliente'));
});

test('status banner states the next step for every conversation state', () => {
  const cases = [
    ['demo-1', 'warning', 'Camila te espera hace 8 min.', 'Tómalo para responderle tú: el asistente se pausa 60 minutos.', 'Tomar chat'],
    ['demo-2', 'info', 'Diego está con el asistente.', 'Tómalo si quieres responderle tú: el asistente se pausa 60 minutos.', 'Tomar chat'],
    ['demo-3', 'success', 'Estás atendiendo a Valentina.', 'Si no respondes en 60:00, el asistente vuelve a tomar el chat.', 'Devolver al asistente'],
  ];
  for (const [id, tone, bold, rest, action] of cases) {
    const html = render(ChatStatusBanner, { chat: repository.get(id), now, onAction: () => {} });
    assert.match(attrsOf(html, /<[a-z]+[^>]*role="status"[^>]*>/), new RegExp(`bg-${tone}-soft`), `${id} tone`);
    assert.ok(html.includes(`<strong`) && text(html).includes(`${bold} ${rest}`), `${id}: ${text(html)}`);
    assert.match(html, new RegExp(`<strong[^>]*>${bold.replace('.', '\\.')}</strong>`));
    assert.equal(html.match(/<button/g)?.length, 1);
    assert.ok(text(html).endsWith(action), action);
  }
  const closed = render(ChatStatusBanner, { chat: repository.get('demo-4'), now, onAction: () => {} });
  assert.ok(text(closed).includes('Conversación cerrada. Si el cliente vuelve a escribir, se reabre con el asistente.'));
  assert.ok(!closed.includes('<button'));
  const fresh = { ...repository.get('demo-1'), messages: [{ id: 'm', kind: 'customer', text: 'Hola', at: now - 5000 }] };
  assert.ok(text(render(ChatStatusBanner, { chat: fresh, now, onAction: () => {} })).includes('Camila te espera hace 1 min.'), 'At least one minute');
});

test('avatars use soft pastel token backgrounds with matching initials chosen by name', () => {
  const tones = new Set();
  for (const name of ['Camila Rojas', 'Diego Muñoz', 'Valentina Soto', 'Pablo Torres', 'Ana', 'Bo', 'Cy', 'Di']) {
    const html = render(ContactAvatar, { name });
    assert.match(html, /bg-(success|info|violet|accent|warning)-soft text-(success|info|violet|accent-ink|warning)\b/, name);
    tones.add(html.match(/bg-(success|info|violet|accent|warning)-soft/)?.[1]);
    assert.equal(html, render(ContactAvatar, { name }), 'Stable per name');
  }
  assert.ok(!tones.has(undefined));
  assert.ok(tones.size >= 3, 'Several strong tones are used');
});

test('S9 Ficha WhatsApp shows the stored bot record and corrections as before -> after', async () => {
  const { LeadRecordPanel } = await import('../components/whatsapp/LeadRecordPanel.tsx');
  const panel = {
    lead_id: 'lead-1', revision: 3, can_resolve: true,
    record: { requirement: 'Pavers for the patio', tax_document: 'factura', purchase_order: 'OC-77', desired_date: '2028-02-29', source_number: '+56911111111', service: 'Pavimentos', use_case: 'Patio', site: { truck_access: false, terrain: 'Tierra' }, ai_summary: { executive_summary: 'Ready to quote' } },
    corrections: [
      { entity: 'opportunity', field: 'titulo', before: 'Patio (human)', after: 'Patio grande', revision: 3, updated_at: '2026-11-11T12:00:00Z' },
      { entity: 'opportunity', field: 'forma_entrega', before: 'retiro_cliente', after: null, revision: 3, updated_at: '2026-11-11T12:00:00Z' },
      { entity: 'customer', field: 'tipo_cliente', before: 'natural', after: 'juridica', revision: 3, updated_at: '2026-11-11T12:00:00Z' },
    ],
  };
  const html = render(LeadRecordPanel, { panel, onResolve: () => {} });
  const plain = text(html);
  assert.ok(plain.includes('Ficha WhatsApp'));
  assert.ok(plain.includes('Revisión 3'));
  for (const fragment of ['Requerimiento', 'Pavers for the patio', 'Documento tributario', 'Factura', 'OC-77', '2028-02-29', '+56911111111', 'Pavimentos', 'Acceso de camión', 'No', 'Tierra', 'Resumen ejecutivo', 'Ready to quote']) assert.ok(plain.includes(fragment), fragment);
  assert.ok(plain.includes('Título') && plain.includes('Patio (human)') && plain.includes('Patio grande'));
  assert.ok(plain.includes('Forma de entrega') && plain.includes('—'));
  assert.ok(plain.includes('Tipo de cliente (cliente)'));
  assert.equal((html.match(/>Aceptar</g) ?? []).length, 3);
  assert.equal((html.match(/>Descartar</g) ?? []).length, 3);
  assert.ok(!plain.includes('Integración pendiente'));
  const readOnly = text(render(LeadRecordPanel, { panel: { ...panel, can_resolve: false }, onResolve: () => {} }));
  assert.ok(!readOnly.includes('Aceptar') && !readOnly.includes('Descartar'));
  assert.ok(readOnly.includes('Patio grande'));
  const clean = text(render(LeadRecordPanel, { panel: { ...panel, corrections: [] }, onResolve: () => {} }));
  assert.ok(clean.includes('Sin correcciones pendientes'));
});

test('S3 S5 S9 chat ownership control shows who attends and only the allowed confirmed actions', async () => {
  const { ChatOwnershipControl } = await import('../components/whatsapp/ChatOwnershipControl.tsx');
  const base = { ownership_version: 4, owner: 'bot', source: null, holder_crm_seller_id: null, holder_name: null, can_take: true, can_release: false, last_command: null };
  const view = (props) => render(ChatOwnershipControl, { onAction: () => {}, ...props });
  const button = (html, label) => attrsOf(html, new RegExp(`<button[^>]*>${label}</button>`));

  const bot = view({ state: base });
  assert.ok(text(bot).includes('Atención del chat'));
  assert.ok(text(bot).includes('Asistente (bot)'));
  assert.ok(button(bot, 'Tomar chat') && !button(bot, 'Tomar chat').includes('disabled=""'));
  assert.ok(!bot.includes('Liberar chat'));

  const human = { ...base, ownership_version: 5, owner: 'human', source: 'crm', holder_crm_seller_id: 'u-1', holder_name: 'Paula Pérez', can_take: false, can_release: true };
  const held = view({ state: human });
  assert.ok(text(held).includes('Atendido por Paula Pérez'));
  assert.ok(button(held, 'Liberar chat'));
  assert.ok(!held.includes('Tomar chat'));

  assert.ok(text(view({ state: { ...human, holder_crm_seller_id: null, holder_name: null, can_release: false } })).includes('Atendido por un vendedor sin cuenta en el CRM'));
  const none = view({ state: { ...human, can_release: false } });
  assert.ok(!none.includes('<button'));

  const sending = view({ state: base, sending: true });
  assert.match(attrsOf(sending, /<[a-z]+[^>]*role="status"[^>]*>/), /role="status"/);
  assert.ok(text(sending).includes('Enviando al asistente…'));
  assert.match(button(sending, 'Tomar chat'), /disabled=""/);
});

test('S3 S4 chat ownership control explains every outcome from the response status, not the HTTP code', async () => {
  const { ChatOwnershipControl } = await import('../components/whatsapp/ChatOwnershipControl.tsx');
  const state = { ownership_version: 4, owner: 'bot', source: null, holder_crm_seller_id: null, holder_name: null, can_take: true, can_release: false, last_command: null };
  const view = (feedback, extra = {}) => render(ChatOwnershipControl, { state: { ...state, ...extra }, feedback, onAction: () => {} });
  const outcome = (status, error_code = null) => ({ kind: 'outcome', action: 'take', status, error_code });

  assert.ok(text(view(outcome('applied'))).includes('El asistente confirmó el cambio.'));
  const stale = view(outcome('ignored_stale'));
  assert.ok(text(stale).includes('El estado cambió en el asistente. Se actualizó la vista.'));
  assert.ok(stale.includes('role="status"'));

  const conflictCommand = { type: 'chat.take', status: 'rejected', http_status: 409, error_code: 'ownership_conflict', holder_crm_seller_id: 'u-2', holder_name: 'Marco Díaz', updated_at: '2026-11-15T12:00:00Z' };
  const conflict = view(outcome('rejected', 'ownership_conflict'), { last_command: conflictCommand });
  assert.ok(text(conflict).includes('Otro vendedor atiende este chat: Marco Díaz'));
  assert.ok(conflict.includes('role="alert"'));
  assert.ok(text(view(outcome('rejected', 'ownership_conflict'), { last_command: { ...conflictCommand, holder_crm_seller_id: null, holder_name: null } })).includes('Otro vendedor atiende este chat: sin cuenta en el CRM'));

  const generic = view(outcome('rejected', 'invalid_seller'));
  assert.ok(text(generic).includes('El asistente rechazó la solicitud'));
  assert.ok(text(generic).includes('invalid_seller'));

  const retry = view(outcome('retryable'));
  assert.ok(text(retry).includes('El asistente no respondió. Puedes reintentar.'));
  assert.ok(attrsOf(retry, /<button[^>]*>Reintentar<\/button>/));

  const unavailable = view({ kind: 'refusal', action: 'take', error: 'chat_commands_unavailable' });
  assert.ok(text(unavailable).includes('La conexión con el asistente aún no está activa.'));
  assert.ok(text(unavailable).includes('Asistente (bot)'));
  assert.ok(!unavailable.includes('<button'));

  assert.ok(text(view({ kind: 'refusal', action: 'take', error: 'result_unrecorded' })).includes('No se pudo confirmar el resultado; revisa el estado en unos segundos.'));
  for (const error of ['forbidden', 'not_holder', 'chat_not_taken', 'already_holder', 'command_in_progress', 'chat_not_linked']) {
    const html = view({ kind: 'refusal', action: 'take', error });
    assert.ok(html.includes('role="alert"'), error);
    assert.ok(!text(html).includes(error), `${error} has a Spanish message`);
  }

  const reloadRetry = render(ChatOwnershipControl, { state: { ...state, last_command: { ...conflictCommand, status: 'retryable', http_status: 503, error_code: null } }, onAction: () => {} });
  assert.ok(text(reloadRetry).includes('El asistente no respondió. Puedes reintentar.'));
  assert.ok(attrsOf(reloadRetry, /<button[^>]*>Reintentar<\/button>/));
  assert.ok(text(render(ChatOwnershipControl, { state: { ...state, last_command: conflictCommand }, onAction: () => {} })).includes('Otro vendedor atiende este chat: Marco Díaz'));
});

test('S1 history maps stored messages to the thread with the real sender, keeping the RPC order', async () => {
  const { toChatMessages } = await import('../lib/whatsapp/history.ts');
  const records = [
    { message_id: 'm1', direction: 'inbound', sender: 'customer', text: 'Necesito un cierre', sent_at: '2026-11-18T10:00:00Z', crm_seller_id: null, seller_name: null },
    { message_id: 'm2', direction: 'outbound', sender: 'bot', text: '¿Cuántos metros?', sent_at: '2026-11-18T10:00:05Z', crm_seller_id: null, seller_name: null },
    { message_id: 'm3', direction: 'outbound', sender: 'seller', text: 'Lo llamo', sent_at: '2026-11-18T10:05:00Z', crm_seller_id: 's-1', seller_name: 'Paula Pérez' },
    { message_id: 'm4', direction: 'outbound', sender: 'seller', text: 'Desde otro número', sent_at: '2026-11-18T10:06:00Z', crm_seller_id: 's-2', seller_name: null },
    { message_id: 'm5', direction: 'outbound', sender: 'system', text: 'Conversación derivada', sent_at: '2026-11-18T10:07:00Z', crm_seller_id: null, seller_name: null },
  ];
  const messages = toChatMessages(records);
  assert.deepEqual(messages.map(m => [m.id, m.kind, m.author]), [
    ['m1', 'customer', undefined], ['m2', 'assistant', undefined], ['m3', 'seller', 'Paula Pérez'],
    ['m4', 'seller', 'Vendedor'], ['m5', 'event', undefined],
  ]);
  assert.equal(messages[0].at, Date.parse('2026-11-18T10:00:00Z'));
  assert.equal(messages[0].text, 'Necesito un cierre');
});

test('S1 ChatThread keeps the demo labels and accepts a real label and author', async () => {
  const { ChatThread } = await import('../components/whatsapp/ChatPrimitives.tsx');
  const demo = render(ChatThread, { messages: [{ id: 'd1', kind: 'seller', text: 'Hola', at: 0 }] });
  assert.ok(demo.includes('aria-label="Mensajes de demostración"'));
  assert.ok(text(demo).includes('Tú'));
  const real = render(ChatThread, { label: 'Historial de WhatsApp', messages: [{ id: 'r1', kind: 'seller', text: 'Hola', at: 0, author: 'Paula Pérez' }] });
  assert.ok(real.includes('aria-label="Historial de WhatsApp"'));
  assert.ok(text(real).includes('Paula Pérez') && !text(real).includes('Tú'));
});

test('S1 WhatsApp history shows the conversation or an empty state', async () => {
  const { WhatsAppHistory } = await import('../components/whatsapp/WhatsAppHistory.tsx');
  const filled = render(WhatsAppHistory, { messages: [{ message_id: 'm1', direction: 'inbound', sender: 'customer', text: 'Necesito un cierre', sent_at: '2026-11-18T10:00:00Z', crm_seller_id: null, seller_name: null }] });
  assert.ok(text(filled).includes('Historial de WhatsApp'));
  assert.ok(text(filled).includes('Necesito un cierre') && text(filled).includes('Cliente'));
  const empty = render(WhatsAppHistory, { messages: [] });
  assert.ok(text(empty).includes('Aún no hay mensajes de WhatsApp en esta oportunidad.'));
});

test('real opportunity chat integrates identity, ownership and history without demo controls or duplicate visible headings', async () => {
  const { OpportunityChatPanel } = await import('../components/whatsapp/OpportunityChatPanel.tsx');
  const { ChatOwnershipControl } = await import('../components/whatsapp/ChatOwnershipControl.tsx');
  const { WhatsAppHistory } = await import('../components/whatsapp/WhatsAppHistory.tsx');
  const state = { owner: 'bot', can_take: true, can_release: false, last_command: null };
  const html = renderToStaticMarkup(React.createElement(OpportunityChatPanel, { contactName: 'Paula Real', opportunityCode: 'OP-42' },
    React.createElement(ChatOwnershipControl, { state, onAction: () => {} }), React.createElement(WhatsAppHistory, { messages: [] })));
  assert.match(html, /<header[^>]*bg-accent-soft/);
  assert.ok(html.includes('Paula Real') && html.includes('OP-42'));
  assert.match(html, /aria-label="Atención del chat"[^>]*bg-info-soft/);
  assert.match(attrsOf(html, /<button[^>]*>Tomar chat<\/button>/), /rounded-full/);
  assert.match(html, /<h3 class="sr-only">Atención del chat<\/h3>/);
  assert.match(html, /<h3 class="sr-only">Historial de WhatsApp<\/h3>/);
  assert.ok(html.includes('ssr-thread') && html.includes('Aún no hay mensajes'));
  for (const absent of ['Opciones', 'Enviar', '60 minutos', '+56', 'DEMO-']) assert.ok(!html.includes(absent), absent);
  const unknown = render(OpportunityChatPanel, {});
  assert.ok(text(unknown).includes('WhatsApp'));
  assert.ok(!unknown.includes('undefined') && !unknown.includes('DEMO-'));
});

test('S1 history opens at the newest message and follows new ones only when the reader is at the end', async () => {
  const { shouldStickToBottom } = await import('../lib/whatsapp/history.ts');
  assert.equal(shouldStickToBottom({ previousCount: 0, count: 20, distanceFromBottom: 900 }), true, 'first load opens at the newest message');
  assert.equal(shouldStickToBottom({ previousCount: 20, count: 21, distanceFromBottom: 10 }), true, 'a new message follows a reader at the end');
  assert.equal(shouldStickToBottom({ previousCount: 20, count: 21, distanceFromBottom: 400 }), false, 'a reader scrolled up stays where they are');
  assert.equal(shouldStickToBottom({ previousCount: 20, count: 20, distanceFromBottom: 10 }), false, 'a refresh with no new message does not move the view');
});

test('a sent message shows at once and is replaced by its stored copy, never twice', async () => {
  const { mergePending, awaitsConfirmation, CONFIRMATION_WINDOW_MS } = await import('../lib/whatsapp/history.ts');
  const record = (message_id, sent_at) => ({ message_id, direction: 'outbound', sender: 'seller', text: 'Hola', sent_at, crm_seller_id: null, seller_name: null });
  const stored = [record('wa-1', '2026-11-18T18:00:00.000Z')];
  const pending = [record('wa-2', '2026-11-18T18:05:00.000Z')];
  assert.deepEqual(mergePending(stored, pending).map(r => r.message_id), ['wa-1', 'wa-2'], 'unconfirmed message is shown after the stored ones');
  assert.deepEqual(mergePending([...stored, record('wa-2', '2026-11-18T18:05:01.000Z')], pending).map(r => r.message_id), ['wa-1', 'wa-2'], 'stored copy replaces the pending one');
  assert.equal(mergePending(stored, []), stored, 'nothing pending keeps the same list');
  const sentAt = Date.parse(pending[0].sent_at);
  assert.equal(awaitsConfirmation(stored, pending, sentAt + 5000), true, 'keeps re-reading while unconfirmed');
  assert.equal(awaitsConfirmation([...stored, record('wa-2', pending[0].sent_at)], pending, sentAt + 5000), false, 'stops once stored');
  assert.equal(awaitsConfirmation(stored, pending, sentAt + CONFIRMATION_WINDOW_MS), false, 'stops after the window');
});

test('chat signals subscribe to the private opportunity topic, re-read on each broadcast and clean up', async () => {
  const { watchChatSignals, chatSignalTopic } = await import('../lib/whatsapp/chat-signal.ts');
  const calls = []; let handler;
  const channel = { on(type, filter, cb) { calls.push(['on', type, filter.event]); handler = cb; return channel; }, subscribe() { calls.push(['subscribe']); return channel; } };
  const client = { realtime: { setAuth: async () => { calls.push(['setAuth']); } }, channel: (name, options) => { calls.push(['channel', name, options.config.private]); return channel; }, removeChannel: (c) => { calls.push(['remove', c === channel]); } };
  let signals = 0;
  const stop = watchChatSignals(client, 'opp-1', () => { signals += 1; });
  await new Promise(resolve => setTimeout(resolve, 0));
  assert.deepEqual(calls, [['setAuth'], ['channel', 'whatsapp:opp:opp-1', true], ['on', 'broadcast', 'message'], ['subscribe']], 'authenticates, then joins the private topic');
  assert.equal(chatSignalTopic('opp-1'), 'whatsapp:opp:opp-1');
  handler(); handler();
  assert.equal(signals, 2);
  stop();
  assert.deepEqual(calls.at(-1), ['remove', true]);
  // Closing before the channel exists never leaves a subscription behind.
  const early = []; const late = watchChatSignals({ channel: () => { early.push('channel'); return channel; }, removeChannel: () => early.push('remove') }, 'opp-2', () => {});
  late(); await new Promise(resolve => setTimeout(resolve, 0));
  assert.deepEqual(early, []);
  // Realtime failures never break the view.
  assert.doesNotThrow(() => watchChatSignals({ channel: () => { throw new Error('down'); }, removeChannel: () => {} }, 'opp-3', () => {})());
});

test('S5 conversations list searches, filters by who attends and describes the last message', async () => {
  const { filterConversations, attendedBy, previewPrefix } = await import('../lib/whatsapp/conversations.ts');
  const row = (opportunity_id, contact_name, owner, extra = {}) => ({ opportunity_id, code: `OP-${opportunity_id}`, title: 'Cierro', contact_name, phone: '+56911112222', assigned_name: null, lost: false, owner, holder_name: owner === 'human' ? 'Jesus' : null, last_message: { text: 'Hola', sender: 'customer', direction: 'inbound', sent_at: '2026-11-18T19:00:00Z' }, ...extra });
  const rows = [row('a', 'Ana Pérez', 'bot'), row('b', 'Beto Soto', 'human'), row('c', 'Carla Díaz', 'bot', { phone: '+56933334444' })];
  assert.deepEqual(filterConversations(rows, '', 'all').map(r => r.opportunity_id), ['a', 'b', 'c'], 'order is kept: the database sorts by last activity');
  assert.deepEqual(filterConversations(rows, '', 'seller').map(r => r.opportunity_id), ['b']);
  assert.deepEqual(filterConversations(rows, '', 'assistant').map(r => r.opportunity_id), ['a', 'c']);
  assert.deepEqual(filterConversations(rows, 'pérez', 'all').map(r => r.opportunity_id), ['a'], 'search ignores case');
  assert.deepEqual(filterConversations(rows, '3333', 'all').map(r => r.opportunity_id), ['c'], 'search by phone');
  assert.deepEqual(filterConversations(rows, 'op-b', 'seller').map(r => r.opportunity_id), ['b'], 'search by code, combined with the filter');
  assert.equal(attendedBy(rows[0]), 'Asistente');
  assert.equal(attendedBy(rows[1]), 'Atiende Jesus');
  assert.equal(attendedBy({ ...rows[1], holder_name: null }), 'Atiende un vendedor');
  assert.equal(previewPrefix({ ...rows[0], last_message: { ...rows[0].last_message, sender: 'bot' } }), 'Asistente: ');
  assert.equal(previewPrefix({ ...rows[0], last_message: { ...rows[0].last_message, sender: 'seller' } }), 'Vendedor: ');
  assert.equal(previewPrefix(rows[0]), '', 'customer messages need no prefix');
  assert.equal(previewPrefix({ ...rows[0], last_message: null }), '');
});

test('1.2d conversations without an opportunity are keyed, named and searched by conversation', async () => {
  const { filterConversations, chatKeyOf, chatRequest, contactLabel } = await import('../lib/whatsapp/conversations.ts');
  const linked = { opportunity_id: 'op-1', conversation_id: 'wa-linked', code: 'OP-1', title: 'Radier', contact_name: 'Ana Pérez', phone: '+56911112222', assigned_name: 'Eva', lost: false, owner: 'bot', holder_name: null, last_message: null };
  const handoff = { ...linked, opportunity_id: null, conversation_id: 'wa-handoff', code: null, title: null, contact_name: 'Carla Díaz', phone: '+56933334444', assigned_name: 'Jesus' };
  const anonymous = { ...handoff, conversation_id: 'wa-anon', contact_name: null, phone: '+56955556666' };
  assert.deepEqual(chatKeyOf(linked), { opportunityId: 'op-1' }, 'a linked conversation keeps the opportunity path');
  assert.deepEqual(chatKeyOf(handoff), { conversationId: 'wa-handoff' });
  assert.deepEqual(chatRequest({ opportunityId: 'op-1' }), { opportunity_id: 'op-1' });
  assert.deepEqual(chatRequest({ conversationId: 'wa-handoff' }), { conversation_id: 'wa-handoff' }, 'exactly one key per request');
  assert.equal(contactLabel(linked), 'Ana Pérez');
  assert.equal(contactLabel(anonymous), '+56955556666', 'phone stands in for an absent name');
  assert.equal(contactLabel({ ...anonymous, phone: null }), 'Cliente de WhatsApp');
  const rows = [linked, handoff, anonymous];
  assert.deepEqual(filterConversations(rows, '', 'all').map(r => r.conversation_id), ['wa-linked', 'wa-handoff', 'wa-anon']);
  assert.deepEqual(filterConversations(rows, 'carla', 'all').map(r => r.conversation_id), ['wa-handoff']);
  assert.deepEqual(filterConversations(rows, '5555', 'assistant').map(r => r.conversation_id), ['wa-anon'], 'rows without name or code are searchable by phone');
  assert.deepEqual(filterConversations(rows, 'op-1', 'all').map(r => r.conversation_id), ['wa-linked'], 'existing code search unchanged');
});
