import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { chromium } from 'playwright';
const root = new URL('./', import.meta.url);
const manifest = JSON.parse(await readFile(new URL('design.json',root),'utf8'));
const browser = await chromium.launch({headless:true});
try {
 for (const viewport of [{width:1280,height:720},{width:1024,height:768},{width:390,height:844}]) {
  for (const board of manifest.artboards) {
   const page=await browser.newPage({viewport}); const errors=[],requests=[];
   page.on('pageerror',e=>errors.push(e.message));
   await page.route(/https?:\/\//,r=>{requests.push(r.request().url());return r.abort();});
   await page.goto(new URL(board.file,root).href);
   if(process.env.CAPTURE==='1'&&viewport.width>=1024) await page.screenshot({path:new URL(board.file.replace('.html',viewport.width===1280?'.png':'-1024.png'),root).pathname,fullPage:true});
   assert.equal(await page.locator('h1').count(),1);
   assert.equal(await page.locator('.sidebar').isVisible(),true);
   assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth),false,'page overflow');
   if(board.file.startsWith('02')) await page.locator('#activity-toggle').click();
   await page.locator('#note').fill('Confirmar retiro con Camila.');
   await page.locator('#add-note').click();
   assert.match(await page.locator('#notes').innerText(),/Confirmar retiro con Camila\./);
   assert.equal(await page.locator('#note').inputValue(),'');
   await page.locator('#draft').fill('¿Confirmas la altura de 2 m?');
   await page.locator('#preview').click();
   assert.match(await page.locator('#draft-result').innerText(),/Simulación · no enviado/);
   assert.match(await page.locator('#draft-result').innerText(),/¿Confirmas la altura de 2 m\?/);
   assert.equal(await page.locator('#thread li').count(),3,'preview must not fabricate sent message');
   if(board.file.startsWith('01')) {
    await page.locator('#priority').selectOption('Normal');
    await page.locator('#save').click();
    assert.match(await page.locator('#saved').innerText(),/Guardado sólo en esta maqueta/);
    await page.getByRole('button',{name:'Cotizaciones y pagos',exact:true}).click();
    assert.match(await page.locator('#commercial-content').innerText(),/Sin cotización emitida/);
   } else if(board.file.startsWith('02')) {
    assert.equal(await page.locator('#activity').isVisible(),true);
    await page.locator('#activity-toggle').click();
    assert.equal(await page.locator('#activity').isVisible(),false);
   } else {
    await page.getByRole('button',{name:/^Orden de compra/}).click();
    assert.match(await page.locator('#stage-content').innerText(),/Sin OC vinculada/);
    assert.match(await page.locator('#current-state').innerText(),/Nueva oportunidad/);
    await page.getByRole('button',{name:/^Despacho/}).click();
    assert.match(await page.locator('#stage-content').innerText(),/Sin guía de despacho/);
    await page.getByRole('button',{name:/^Cotización/}).click();
    await page.locator('#stage-action').click();
    assert.match(await page.locator('#action-result').innerText(),/No se creó ningún documento/);
   }
   await page.locator('#preview').focus();
   await page.keyboard.press('Tab');
   await page.keyboard.press('Shift+Tab');
   assert.equal(await page.locator('#preview').evaluate(e=>getComputedStyle(e).outlineWidth),'2px');
   const metrics=await page.evaluate(()=>({pageWidth:innerWidth,scrollWidth:document.documentElement.scrollWidth,sidebar:document.querySelector('.sidebar').getBoundingClientRect().width,panes:[...document.querySelectorAll('.panel')].map(e=>({width:Math.round(e.getBoundingClientRect().width),height:Math.round(e.getBoundingClientRect().height)}))}));
   assert.deepEqual(errors,[]);assert.deepEqual(requests,[]);
   console.log(JSON.stringify({file:board.file,viewport,metrics,result:'PASS: local controls, channel separation, focus, no overflow, no external requests or JS errors'}));
   await page.close();
  }
 }
}finally{await browser.close();}
