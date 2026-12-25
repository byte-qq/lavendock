import assert from 'node:assert/strict';
import {chromium} from 'playwright';
import {launchOptions} from './browser-runtime.mjs';

const base = process.env.CODEX_WEBUI_TEST_URL || 'http://127.0.0.1:8899';
const browser = await chromium.launch(launchOptions());
try {
  for (const reducedMotion of ['no-preference', 'reduce']) {
    const page = await browser.newPage({reducedMotion});
    await page.addInitScript(() => { if (window === window.top) localStorage.setItem('codex-webui-locale', 'en'); });
    await page.goto(base);
    await page.waitForFunction(() => globalThis.__codexWebuiDebug?.syncTurnSnapshot);
    await page.evaluate(() => {
      const api = globalThis.__codexWebuiDebug;
      const threadId = 'activity-stability-thread';
      api.state.active = {id: threadId, cwd: '/tmp', turns: []};
      api.notify('item/started', {threadId, turnId: 'tool-turn',
        item: {type: 'webSearch', id: 'fake-search', query: 'fixture'}});
    });
    const holder = page.locator('[data-item-id="fake-search"] .activity-motion');
    await holder.locator(':scope > .icon-slot').waitFor();
    const activityReplay=await page.evaluate(()=>{
      const api=globalThis.__codexWebuiDebug;
      const search={type:'webSearch',id:'fake-search',status:'inProgress',query:'fixture'};
      const finished={type:'commandExecution',id:'finished-shell',status:'completed',command:'bun test',aggregatedOutput:'ok'};
      const live={type:'commandExecution',id:'live-shell',status:'inProgress',command:'bun run check',aggregatedOutput:'building'};
      const replay=(...items)=>api.syncTurnSnapshot({id:'tool-turn',status:'inProgress',items},'activity-stability-thread');
      const row=id=>document.querySelector('[data-item-id="'+id+'"]');
      const searchRow=row(search.id),holder=searchRow.querySelector('.activity-motion');
      const icon=holder.firstElementChild,animation=icon.getAnimations()[0];
      replay(search,finished,live);
      const finishedRow=row(finished.id),finishedOutput=finishedRow.nextElementSibling;
      const observer=new MutationObserver(()=>{});
      observer.observe(finishedRow,{subtree:true,attributes:true,childList:true,characterData:true});
      observer.observe(finishedOutput,{subtree:true,attributes:true,childList:true,characterData:true});
      const liveRow=row(live.id);
      liveRow.click();
      const liveIcon=liveRow.querySelector('.activity-command-icon');
      const liveOutput=liveRow.nextElementSibling.querySelector('.command-shell-output pre');
      const detail=searchRow.querySelector('.activity-detail');
      replay({...search},{...finished},{...live,aggregatedOutput:'building\nbundled'});
      replay({...search,query:'updated query'}, {...finished},{...live,aggregatedOutput:'building\nbundled'});
      const result={
        settledMutations:observer.takeRecords().length,
        sameMotion:holder===searchRow.querySelector('.activity-motion')&&icon===holder.firstElementChild&&
          animation===icon.getAnimations()[0],
        sameDetail:detail===searchRow.querySelector('.activity-detail'),
        detail:detail.textContent,
        sameCommand:liveIcon===liveRow.querySelector('.activity-command-icon')&&
          liveOutput===liveRow.nextElementSibling.querySelector('.command-shell-output pre'),
        output:liveOutput.textContent,
        expanded:liveRow.getAttribute('aria-expanded'),
      };
      observer.disconnect();
      return result;
    });
    assert.deepEqual(activityReplay,{
      settledMutations:0,sameMotion:true,sameDetail:true,detail:'updated query',
      sameCommand:true,output:'building\nbundled',expanded:'true',
    });
    await page.evaluate(() => globalThis.__codexWebuiDebug.notify('item/completed', {
      threadId: 'activity-stability-thread', turnId: 'tool-turn',
      item: {type: 'webSearch', id: 'fake-search', query: 'updated query'},
    }));
    assert.equal(await holder.evaluate(node => Boolean(node.querySelector(':scope > .icon-slot'))), true);
    assert.equal(await holder.locator('.icon-slot').evaluate(icon => icon.getAnimations().length), 0);
    const stability=await page.evaluate(()=>{
      const api=globalThis.__codexWebuiDebug,threadId=api.state.active.id;
      const message={type:'agentMessage',id:'intro',text:'Progress',phase:'commentary'};
      api.syncTurnSnapshot({id:'calls',status:'inProgress',items:[message]});
      const text=api.state.items.get('intro').querySelector('.message-text').firstChild;
      const items=[message];
      const heights=[];
      for(let n=0;n<6;n++){
        const item={id:'call-'+n,type:'commandExecution',command:'echo hello',status:'completed',exitCode:0};
        api.notify('item/started',{threadId,turnId:'calls',item});
        api.notify('item/completed',{threadId,turnId:'calls',item});
        items.push(item);
        api.syncTurnSnapshot({id:'calls',status:'inProgress',items});
        heights.push(api.state.turns.get('calls').offsetHeight);
      }
      return {stable:text.isConnected,heights};
    });
    assert(stability.stable);
    assert(stability.heights.every((h,i,a)=>i===0||h>=a[i-1]));
    await page.close();
  }
  console.log('Activity rows, output and animations stay mounted across turn snapshots');
} finally {
  await browser.close();
}
