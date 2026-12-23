import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import { launchOptions } from './browser-runtime.mjs';

const browser=await chromium.launch(launchOptions());
const results=[];

for(const width of [1101,1150,1190]){
  const page=await browser.newPage({viewport:{width,height:800},colorScheme:'dark'});
  await page.addInitScript(() => localStorage.setItem('codex-webui-locale', 'en'));
  await page.goto(process.env.CODEX_WEBUI_TEST_URL||'http://127.0.0.1:8899',{waitUntil:'networkidle'});
  await page.waitForFunction(()=>globalThis.__codexWebuiDebug);
  await page.evaluate(()=>{
    const api=globalThis.__codexWebuiDebug;
    api.notify('turn/diff/updated',{turnId:'responsive-turn',threadId:'responsive-thread',diff:'diff --git a/src/a.ts b/src/a.ts\n--- a/src/a.ts\n+++ b/src/a.ts\n@@ -1 +1 @@\n-old();\n+next();\n'});
    document.querySelector('#reviewMode').click();
  });
  await page.click('#toggleSidePanel');
  await page.click('[data-side-panel-action="review"]');
  await page.waitForFunction(()=>document.activeElement?.id==='closeSidePanel');
  const result=await page.evaluate(()=>({width:innerWidth,scrollWidth:document.documentElement.scrollWidth,mainWidth:document.querySelector('.conversation-shell').getBoundingClientRect().width,panelWidth:document.querySelector('#sidePanel').getBoundingClientRect().width,ariaModal:document.querySelector('#sidePanel').getAttribute('aria-modal'),conversationInert:document.querySelector('.conversation-shell').inert,activeId:document.activeElement?.id}));
  results.push(result);
  await page.close();
}

for(const width of [320,360]){
  const page=await browser.newPage({viewport:{width,height:700},isMobile:true,hasTouch:true,colorScheme:'dark'});
  await page.addInitScript(() => localStorage.setItem('codex-webui-locale', 'en'));
  await page.goto(process.env.CODEX_WEBUI_TEST_URL||'http://127.0.0.1:8899',{waitUntil:'networkidle'});
  await page.click('#toggleBottomPanel');
  const bottom=await page.evaluate(()=>{const panel=document.querySelector('#bottomPanel').getBoundingClientRect();return {width:innerWidth,scrollWidth:document.documentElement.scrollWidth,panel,title:document.querySelector('#bottomPanelTab').textContent.trim(),utilityVisible:!document.querySelector('#bottomPanelUtility').hidden}});
  await page.click('#bottomPanelTab');
  const launcher=await page.evaluate(()=>{const panel=document.querySelector('#bottomPanel').getBoundingClientRect(),buttons=[...document.querySelectorAll('[data-bottom-panel-action]')].map(node=>node.getBoundingClientRect().toJSON());return {title:document.querySelector('#bottomPanelTab').textContent.trim(),visible:!document.querySelector('#bottomPanelLauncher').hidden,buttonsInside:buttons.every(rect=>rect.left>=panel.left&&rect.right<=panel.right)}});
  await page.click('[data-bottom-panel-action="terminal"]');
  await page.waitForFunction(()=>document.querySelector('#terminalHost')?.dataset.connected==='true');
  const terminal=await page.evaluate(()=>({title:document.querySelector('#bottomPanelTab').textContent.trim(),utilityVisible:!document.querySelector('#bottomPanelUtility').hidden,visible:!document.querySelector('#terminalHost').hidden,connected:document.querySelector('#terminalHost').dataset.connected,xterm:Boolean(document.querySelector('#terminalHost .xterm'))}));
  const result={...bottom,launcher,terminal};
  results.push(result);
  await page.close();
}

{
  const page=await browser.newPage({viewport:{width:1190,height:800},colorScheme:'dark'});
  await page.addInitScript(() => localStorage.setItem('codex-webui-locale', 'en'));
  await page.goto(process.env.CODEX_WEBUI_TEST_URL||'http://127.0.0.1:8899',{waitUntil:'networkidle'});
  await page.click('#toggleSidePanel');
  await page.waitForFunction(()=>document.querySelector('.conversation-shell').inert&&document.querySelector('#sidePanel').getAttribute('aria-modal')==='true');
  const overlay=await page.evaluate(()=>({conversationInert:document.querySelector('.conversation-shell').inert,modal:document.querySelector('#sidePanel').getAttribute('aria-modal')}));
  await page.setViewportSize({width:1280,height:800});
  await page.waitForFunction(()=>!document.querySelector('.conversation-shell').inert&&document.querySelector('#sidePanel').getAttribute('aria-modal')==='false');
  const docked=await page.evaluate(()=>({conversationInert:document.querySelector('.conversation-shell').inert,modal:document.querySelector('#sidePanel').getAttribute('aria-modal')}));
  await page.setViewportSize({width:1190,height:800});
  await page.waitForFunction(()=>document.querySelector('.conversation-shell').inert&&document.querySelector('#sidePanel').getAttribute('aria-modal')==='true'&&document.activeElement?.id==='closeSidePanel');
  const overlayAgain=await page.evaluate(()=>({conversationInert:document.querySelector('.conversation-shell').inert,modal:document.querySelector('#sidePanel').getAttribute('aria-modal'),activeId:document.activeElement?.id}));
  results.push({breakpointSync:{overlay,docked,overlayAgain}});
  await page.close();
}

{
  const page = await browser.newPage({viewport: {width: 1920, height: 1080}, reducedMotion: 'reduce'});
  await page.goto(process.env.CODEX_WEBUI_TEST_URL || 'http://127.0.0.1:8899');
  await page.click('#toggleSidePanel');
  const handle = page.locator('#rightPanelResize');
  const width = selector => page.locator(selector).evaluate(node => node.offsetWidth);
  await handle.waitFor();
  assert.equal(await width('#sidePanel'), 460);
  const bounds = await handle.boundingBox();
  const x = bounds.x + bounds.width / 2;
  const y = bounds.y + 55;
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x - 180, y, {steps: 6});
  await page.mouse.up();
  assert.equal(await width('#sidePanel'), 640);
  assert.equal(await page.evaluate(() => localStorage.getItem('lezi:rightPanelWidth')), '640');

  await handle.press('End');
  assert.equal(await width('.conversation-shell'), 440);
  await handle.press('Home');
  assert.equal(await width('#sidePanel'), 280);
  await handle.press('ArrowLeft');
  assert.equal(await width('#sidePanel'), 304);

  await page.evaluate(() => localStorage.setItem('lezi:interfaceScale', '1.25'));
  await page.reload();
  await page.click('#toggleSidePanel');
  assert.equal(await width('#sidePanel'), 304);
  const scaled = await handle.boundingBox();
  await page.mouse.move(scaled.x + scaled.width / 2, scaled.y + 55);
  await page.mouse.down();
  await page.mouse.move(scaled.x + scaled.width / 2 - 100, scaled.y + 55, {steps: 5});
  await page.mouse.up();
  assert.equal(await width('#sidePanel'), 384);
  await page.click('#closeSidePanel');
  await page.click('#toggleSummaryPanel');
  assert.equal(await width('#summaryPanel'), 384);
  await page.waitForFunction(() => document.querySelector('#rightPanelResize').getAttribute('aria-controls') === 'summaryPanel');

  await page.setViewportSize({width: 1250, height: 850});
  assert.equal(await width('.conversation-shell'), 440);
  await page.setViewportSize({width: 390, height: 760});
  await handle.waitFor({state: 'hidden'});
  assert.equal(await page.locator('#summaryPanel').evaluate(node => node.getBoundingClientRect().width), 390);
  await page.click('#closeSummaryPanel');
  await page.click('#toggleSidePanel');
  assert.equal(await page.locator('#sidePanel').evaluate(node => node.getBoundingClientRect().width), 390);
  await page.setViewportSize({width: 1920, height: 1080});
  assert.equal(await width('#sidePanel'), 384);
  await page.close();
}

await browser.close();
console.log(JSON.stringify(results,null,2));
const sync=results.find(result=>result.breakpointSync)?.breakpointSync;
const invalidPanel = results.some(result => {
  if (result.scrollWidth > result.width) return true;
  if ('ariaModal' in result && (result.ariaModal !== 'true' || !result.conversationInert || result.activeId !== 'closeSidePanel')) return true;
  if ('title' in result && (result.title !== 'New tab' || result.utilityVisible || result.launcher.title !== 'New tab' || !result.launcher.visible || !result.launcher.buttonsInside || result.terminal.title !== 'Terminal' || result.terminal.utilityVisible || !result.terminal.visible || result.terminal.connected !== 'true' || !result.terminal.xterm)) return true;
  return false;
});
if(invalidPanel||!sync?.overlay.conversationInert||sync.overlay.modal!=='true'||sync.docked.conversationInert||sync.docked.modal!=='false'||!sync.overlayAgain.conversationInert||sync.overlayAgain.modal!=='true'||sync.overlayAgain.activeId!=='closeSidePanel')process.exit(1);
