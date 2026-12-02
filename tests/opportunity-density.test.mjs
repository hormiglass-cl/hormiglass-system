import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { chromium } from 'playwright';

const require = createRequire(import.meta.url);
// Isolated geometry check: actual module CSS and emitted Tailwind utilities,
// representative containers only. This is not an authenticated application render.
test('opportunity compact spacing is bounded to short pointer desktops', async () => {
  const postcss = require('postcss');
  const tailwind = require('@tailwindcss/postcss');
  const globals = new URL('../app/globals.css', import.meta.url);
  const utilities = (await postcss([tailwind()]).process(await readFile(globals, 'utf8'), { from: globals.pathname })).css;
  const density = await readFile(new URL('../app/ventas/OpportunityDensity.module.css', import.meta.url), 'utf8').catch(error => { if (error.code === 'ENOENT') return ''; throw error; });
  const browser = await chromium.launch({ headless: true });
  try {
    for (const [width, height, touch, compact] of [[1280,720,false,true], [1440,900,false,false], [1280,900,false,false], [1280,720,true,false], [390,844,true,false]]) {
      const context = await browser.newContext({ viewport: { width, height }, hasTouch: touch });
      const page = await context.newPage();
      await page.route('**/*', route => route.abort());
      await page.setContent(`<style>${utilities.replace(/@font-face\s*\{[^}]*\}/g, '')}\n${density}</style>
        <section class="shell"><header class="toolbar flex px-4 py-2"><button class="h-8 w-8">×</button></header>
        <nav class="rail railExpanded flex flex-col p-3 md:w-64"><button class="flex gap-2 px-2.5 py-2 text-xs"><span class="h-3.5 w-3.5 shrink-0">□</span><span>Producción y logística</span><span>12</span></button></nav>
        <nav class="rail flex p-3 md:w-16"></nav>
        <div class="summary px-6 pt-5"><h2 class="text-[28px]">Oportunidad</h2><div class="metadata pb-5">ID</div></div>
        <div class="activityHeader px-5 py-3">Actividad</div><div class="activityFeed px-5">Historial</div>
        <div class="composer px-5 py-3"><textarea rows="2" class="min-h-[56px] text-sm"></textarea><button class="p-2.5"><span class="block h-4 w-4">➤</span></button></div></section>`);
      const geometry = await page.evaluate(() => {
        const style = selector => getComputedStyle(document.querySelector(selector));
        const rail = document.querySelector('.railExpanded');
        const label = rail.querySelector('button');
        return { rail: rail.getBoundingClientRect().width, collapsed: document.querySelector('nav:not(.railExpanded)').getBoundingClientRect().width,
          summary: style('.summary').paddingLeft, top: style('.summary').paddingTop, metadata: style('.metadata').paddingBottom,
          toolbar: style('.toolbar').paddingTop, activityHeader: style('.activityHeader').paddingTop, activityFeed: style('.activityFeed').paddingLeft,
          composer: style('.composer').paddingTop, textarea: style('textarea').minHeight,
          button: document.querySelector('.composer button').getBoundingClientRect().height, title: style('h2').fontSize,
          labelFits: label.scrollWidth <= label.clientWidth };
      });
      console.log(JSON.stringify({ width, height, touch, compact, ...geometry }));
      assert.equal(geometry.summary, compact ? '14px' : '24px');
      assert.equal(geometry.top, compact ? '14px' : '20px');
      assert.equal(geometry.metadata, compact ? '12px' : '20px');
      assert.equal(geometry.toolbar, compact ? '4px' : '8px');
      assert.equal(geometry.activityHeader, compact ? '8px' : '12px');
      assert.equal(geometry.activityFeed, compact ? '12px' : '20px');
      assert.equal(geometry.composer, compact ? '8px' : '12px');
      assert.equal(geometry.textarea, compact ? '48px' : '56px');
      assert.equal(geometry.button, 36, 'Send hit area remains unchanged');
      assert.equal(geometry.title, '28px', 'Typography is unchanged');
      if (width >= 1024) { assert.equal(geometry.rail, compact ? 208 : 256); assert.equal(geometry.collapsed, 64); assert.ok(geometry.labelFits); }
      await page.locator('textarea').focus();
      await page.keyboard.type('Comentario largo '.repeat(30));
      assert.equal(await page.locator('textarea').inputValue(), 'Comentario largo '.repeat(30), 'Composer remains editable and scrollable');
      assert.equal(await page.locator('textarea').evaluate(node => document.activeElement === node && node.scrollHeight >= node.clientHeight), true);
      await context.close();
    }
    const source = await readFile(new URL('../app/ventas/page.tsx', import.meta.url), 'utf8');
    for (const name of ['shell', 'toolbar', 'rail', 'railExpanded', 'summary', 'metadata', 'activityHeader', 'activityFeed', 'composer']) assert.ok(source.includes(`density.${name}`), `Real opportunity binds ${name}`);
  } finally { await browser.close(); }
});
