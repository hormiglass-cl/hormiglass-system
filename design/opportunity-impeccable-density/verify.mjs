import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

// Local design verification only. Chromium's isolated temporary profile is closed
// in finally; screenshots are intentional review evidence in this design folder.
const root = new URL('./', import.meta.url);
const manifest = JSON.parse(await readFile(new URL('design.json', root), 'utf8'));
const browser = await chromium.launch({ headless: true });
const expected = [[20, 0], [0, 40], [20, 16]];
const baselines = new Map();
try {
  for (const viewport of [{ width: 1280, height: 720 }, { width: 1366, height: 768 }]) {
    const size = `${viewport.width}x${viewport.height}`;
    for (const [i, board] of manifest.artboards.entries()) {
      const page = await browser.newPage({ viewport, deviceScaleFactor: 1 });
      const errors = [], requests = [];
      page.on('pageerror', e => errors.push(e.message));
      await page.route(/https?:\/\//, route => { requests.push(route.request().url()); return route.abort(); });
      await page.goto(new URL(board.file, root).href);
      const snapshot = () => page.evaluate(() => {
        const q = s => document.querySelector(s);
        const box = s => { const r = q(s).getBoundingClientRect(); return { x: r.x, y: r.y, width: r.width, height: r.height }; };
        const styles = el => { const s = getComputedStyle(el); return [s.fontFamily, s.fontSize, s.lineHeight, s.fontWeight, s.letterSpacing]; };
        const details = q('.details'), ds = getComputedStyle(details);
        // Playwright's screenshot caret hiding can leave style="" on textarea.
        // Ignore only empty attributes on a clone, never actual style changes.
        const topology = q('.op').cloneNode(true);
        topology.querySelectorAll('[style=""]').forEach(el => el.removeAttribute('style'));
        return {
          summary: box('.details').width - parseFloat(ds.paddingLeft) - parseFloat(ds.paddingRight),
          thread: box('.thread').height,
          rail: box('.rail').width,
          leftWidth: box('.left').width,
          columnsWidth: box('.columns').width,
          summaryPadding: ds.paddingLeft,
          textarea: box('textarea').height,
          sidebar: box('.sidebar'),
          sidebarHTML: q('.sidebar').innerHTML,
          typography: [...q('.op').querySelectorAll('*')].map(styles),
          topology: topology.innerHTML,
          horizontalOverflow: [...document.querySelectorAll('body,.viewer,.rail,.details,.right,.thread,.actions,.record,.fields')].filter(el => el.scrollWidth > el.clientWidth + 1).map(el => el.className || el.tagName),
          order: [box('.rail').x, box('.details').x, box('.right').x],
          heights: ['.toolbar','.tabbar','.identity','.status','.composer'].map(s => [s, box(s).height]),
          font: getComputedStyle(q('h1')).fontSize,
          focusOutline: getComputedStyle(q('#compare')).outlineStyle,
          zoom: getComputedStyle(q('.op')).zoom,
          transform: getComputedStyle(q('.op')).transform
        };
      });
      const proposal = await snapshot();
      assert.deepEqual(proposal.horizontalOverflow, [], `${board.file} proposal horizontal overflow`);
      assert.equal(proposal.zoom, '1');
      assert.equal(proposal.transform, 'none');
      await page.screenshot({ path: fileURLToPath(new URL(`evidence/${board.file.replace('.html','')}-${size}-proposal.png`, root)), fullPage: true });
      await page.getByRole('button', { name: 'Ver base compacta', exact: true }).click();
      assert.equal(await page.locator('#compare').getAttribute('aria-pressed'), 'false');
      const base = await snapshot();
      assert.deepEqual(base.horizontalOverflow, [], `${board.file} base horizontal overflow`);
      assert.equal(base.rail, 208);
      assert(Math.abs(base.leftWidth/base.columnsWidth - .64) < .0001, 'source default is 64% before the 4px splitter');
      assert.equal(base.summaryPadding, '14px');
      assert.equal(base.textarea, 48);
      assert.equal(base.sidebar.width, 272);
      assert.equal(base.font, '22px');
      assert.deepEqual(proposal.typography, base.typography, 'all opportunity typography stays unchanged');
      assert.deepEqual(proposal.sidebar, base.sidebar);
      assert.equal(proposal.sidebarHTML, base.sidebarHTML);
      assert.equal(proposal.topology, base.topology, 'toggle must not change content, order, features or controls');
      assert(base.order[0] < base.order[1] && base.order[1] < base.order[2]);
      assert(proposal.order[0] < proposal.order[1] && proposal.order[1] < proposal.order[2]);
      if (baselines.has(size)) assert.deepEqual(base, baselines.get(size), 'same compact baseline across all boards');
      else baselines.set(size, base);
      const gained = [Math.round(proposal.summary-base.summary), Math.round(proposal.thread-base.thread)];
      assert.deepEqual(gained, expected[i], `${board.file}: actual gained dimensions`);
      await page.screenshot({ path: fileURLToPath(new URL(`evidence/${board.file.replace('.html','')}-${size}-base.png`, root)), fullPage: true });
      await page.getByRole('button', { name: 'Ver propuesta', exact: true }).click();
      assert.equal(await page.locator('#compare').getAttribute('aria-pressed'), 'true');
      assert.deepEqual(await snapshot(), proposal, 'round trip preserves proposal');
      await page.locator('#compare').focus();
      await page.keyboard.press('Space');
      assert.equal(await page.locator('#compare').getAttribute('aria-pressed'), 'false');
      const focus = await page.locator('#compare').evaluate(el => { const s = getComputedStyle(el); return [s.outlineStyle,s.outlineWidth]; });
      assert.deepEqual(focus, ['solid','2px']);
      await page.keyboard.press('Space');
      await page.getByRole('tab', { name: 'Actividad', exact: true }).click();
      assert.equal(await page.locator('#activity-panel').isVisible(), true);
      assert.equal(await page.locator('#whatsapp-panel').isVisible(), false);
      await page.keyboard.press('ArrowRight');
      assert.equal(await page.locator('#whatsapp-panel').isVisible(), true);
      assert.equal(await page.locator('#whatsapp-tab').getAttribute('aria-selected'), 'true');
      assert.equal(await page.locator('.send').isDisabled(), true);
      await page.locator('#comment').fill('   ');
      assert.equal(await page.locator('.send').isDisabled(), true);
      await page.getByRole('button', { name: 'Mencionar a Paula', exact: true }).click();
      assert.match(await page.locator('#comment').inputValue(), /@Paula /);
      await page.locator('#comment').fill('Revisar retiro en fábrica.');
      await page.getByRole('button', { name: 'Añadir comentario sólo en esta maqueta', exact: true }).click();
      assert.equal(await page.locator('#activity-panel').isVisible(), true);
      assert.match(await page.locator('#notes').innerText(), /Revisar retiro en fábrica\.[\s\S]*Comentario local de maqueta · no enviado/);
      assert.equal(await page.locator('#comment').inputValue(), '');
      assert.equal(await page.locator('.send').isDisabled(), true);
      await page.locator('#state').selectOption({ label: 'En negociación' });
      assert.equal(await page.locator('#state').inputValue(), 'En negociación');
      assert.deepEqual(errors, []);
      assert.deepEqual(requests, [], 'no external resources or network requests');
      console.log(JSON.stringify({ file:board.file, viewport:size, baseline:{ summary:base.summary,thread:base.thread,rail:base.rail,padding:base.summaryPadding,textarea:base.textarea,sidebar:base.sidebar.width }, proposal:{ summary:proposal.summary,thread:proposal.thread,rail:proposal.rail,padding:proposal.summaryPadding }, gained, checks:'PASS: no horizontal overflow; same baseline/topology/typography/sidebar; keyboard toggle/tabs; local comment/mention/select; no network/errors' }));
      await page.close();
    }
  }
} finally { await browser.close(); }
