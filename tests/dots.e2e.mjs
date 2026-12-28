import assert from 'node:assert/strict';
import {chromium} from 'playwright';
import {launchOptions} from './browser-runtime.mjs';

const browser = await chromium.launch(launchOptions());
try {
  for (const width of [1280,375]) {
    const page = await browser.newPage({viewport:{width,height:760},reducedMotion:'reduce'});
    page.setDefaultTimeout(4500);
    const errors = [];
    page.on('pageerror',error=>errors.push(error.message));
    if (width===375) await page.addInitScript(()=>{crypto.randomUUID=undefined;});
    await page.addInitScript(locale=>window===top&&localStorage.setItem('codex-webui-locale',locale),width===375?'ru':'zh-CN');
    let empty = true, incoming = false;
    const sent = [], reads = [];
    let paused=false, uploads=0, earlierRequests=0;
    const latest = '<b>hello</b>\n'+'line\n'.repeat(60);
    await page.route('**/api/dots/upload',route=>{
      uploads++;
      assert.equal(decodeURIComponent(route.request().headers()['x-dot-file']).includes('файл.txt'),true);
      assert.equal(route.request().postData(),'hello');
      return route.fulfill({json:{token:'token'}});
    });
    await page.route('**/api/dots',route=>{
      const {action,id,key,text,requestId,before} = route.request().postDataJSON();
      if (action==='runtime') {
        const {operation}=route.request().postDataJSON();
        if (operation!=='status') paused=operation==='pause';
        return route.fulfill({json:{paused}});
      }
      if (action==='send' && !text) {
        assert.deepEqual(route.request().postDataJSON().tokens,['token']);
        return route.fulfill({json:{message:{id:'file',mine:true,names:['файл.txt']}}});
      }
      if (action==='read') {
        reads.push(id);
        return route.fulfill({json:{ok:true}});
      }
      if (action==='send') sent.push(requestId);
      if (sent.length===1 && action==='send') return route.fulfill({status:502});
      if (action==='history' && key==='two') {
        return route.fulfill({json:{messages:[
          {id:'long',mine:true,text:'line\n'.repeat(65)},
          ...(incoming ? [{id:'fresh',text:'New message'}] : []),
        ]}});
      }
      if (action==='history' && before) earlierRequests++;
      const json = {
        list:{owner:'test',dots:empty?[]:[{id:'one',name:'Example',primary:true,unread:reads.length?0:3},{id:'two',name:'Other',shared:true}]},
        open:{key:id,personal:id==='one'},
        history:{activity:'working',messages:[{id:before?'0':'1',createdAt:'2026-12-28T00:34:19Z',text:before?'Earlier':latest}],before:before?null:'prev'},
        send:{message:{id:'2',mine:true,text}},
      }[action];
      return route.fulfill({json});
    });
    await page.goto(process.env.CODEX_WEBUI_TEST_URL);
    const dialog = page.locator('#dotsDialog');
    const prompt = page.locator('#prompt');
    await prompt.fill('Coding draft');
    if (width===375) await page.click('#toggleSidebar');
    await page.click('#openDots');
    await dialog.getByText(width===375?'У тебя пока нет Dots.':'你还没有 Dot。').waitFor();
    await dialog.locator('.dots-close').click();
    assert.equal(await prompt.inputValue(),'Coding draft');
    empty = false;
    await prompt.fill('/dots');
    await prompt.press('Enter');
    await dialog.getByText('Example').waitFor();
    assert.equal(await page.locator('#dotsUnread').textContent(),'3');
    assert.equal(await dialog.locator('.dots-count:visible').textContent(),'3');
    assert.deepEqual(reads,[]);
    await dialog.getByText('Example').click();
    await page.waitForFunction(()=>document.querySelector('#dotsUnread').hidden);
    assert.deepEqual(reads,['1']);
    await dialog.locator('p').waitFor();
    assert.equal(await dialog.locator('p').textContent(),latest);
    assert.equal(await dialog.locator('.dots-older').count(),0);
    assert.equal(earlierRequests,0);
    const scroller = dialog.locator('section');
    const y = await scroller.evaluate(el=>{
      el.scrollTop=70;
      return el.firstElementChild.getBoundingClientRect().top;
    });
    await dialog.getByText('Earlier',{exact:true}).waitFor();
    assert.equal(earlierRequests,1);
    assert.ok(Math.abs(await scroller.evaluate(el=>el.lastElementChild.getBoundingClientRect().top)-y)<2);
    if (width===375) {
      await page.evaluate(()=>document.documentElement.style.setProperty('--app-viewport-height','900px'));
      await page.setViewportSize({width,height:630});
      assert.ok(await dialog.evaluate(el=>el.querySelector('header').getBoundingClientRect().top>=0 &&
        el.querySelector('form').getBoundingClientRect().bottom<=innerHeight));
    }
    await scroller.evaluate(el=>el.scrollTop=el.scrollHeight);
    const input = dialog.locator('textarea');
    const settings = dialog.locator('.dots-settings');
    await settings.click();
    await dialog.locator('.dots-toggle').click();
    await dialog.locator('.dots-state').getByText(width===375?'На паузе':'已暂停').waitFor();
    assert.ok(await dialog.locator('.dots-cycle').isHidden());
    await dialog.locator('.dots-toggle').click();
    await dialog.locator('.dots-cycle').waitFor();
    await settings.click();
    const file={name:'файл.txt',mimeType:'text/plain',buffer:Buffer.from('hello')};
    const picker=dialog.locator('input[type=file]');
    await picker.setInputFiles(file);
    await dialog.locator('.dots-files button').click();
    assert.equal(uploads,0);
    await picker.setInputFiles(file);
    const dock=dialog.locator('.dots-dock');
    if (width===375) assert.ok(await dock.isHidden());
    else {
      await input.fill('Keep me');
      await dock.click();
      assert.equal(await dialog.evaluate(el=>el.matches(':modal')),false);
      await prompt.fill('Parallel Codex draft');
      assert.ok(await page.evaluate(()=>document.querySelector('main').getBoundingClientRect().right<=document.querySelector('#dotsDialog').getBoundingClientRect().left+1));
      assert.ok(await dialog.evaluate(el=>el.scrollWidth<=el.clientWidth));
      const assertPanelBesideDots = async selector => {
        const layout = await page.locator(selector).evaluate(panel=>{
          const conversation = document.querySelector('.conversation-shell');
          const chat = conversation.getBoundingClientRect();
          const dots = document.querySelector('#dotsDialog.dots-docked[open]').getBoundingClientRect();
          const bounds = panel.getBoundingClientRect();
          return {
            beside: Math.abs(chat.right-bounds.left)<1 && Math.abs(bounds.right-dots.left)<1,
            width: bounds.width,
            modal: panel.getAttribute('aria-modal')==='true',
            inert: conversation.inert,
          };
        });
        assert.ok(layout.beside && !layout.modal && !layout.inert,JSON.stringify(layout));
        assert.ok(layout.width>=220 && layout.width<=360,JSON.stringify(layout));
      };
      await page.click('#toggleSidePanel');
      await assertPanelBesideDots('#sidePanel');
      await page.click('#toggleSummaryPanel');
      assert.ok(await page.locator('#sidePanel').isHidden());
      await assertPanelBesideDots('#summaryPanel');
      await page.setViewportSize({width:1100,height:760});
      await assertPanelBesideDots('#summaryPanel');
      const resize = page.locator('#rightPanelResize');
      await resize.press('Home');
      await assertPanelBesideDots('#summaryPanel');
      await dock.click();
      assert.equal(await dialog.evaluate(el=>el.matches(':modal')),true);
      assert.equal(await page.locator('#summaryPanel').getAttribute('aria-modal'),'true');
      await dock.click();
      await assertPanelBesideDots('#summaryPanel');
      await page.click('#closeSummaryPanel');
      await page.setViewportSize({width,height:760});
      await dock.click();
      assert.equal(await dialog.evaluate(el=>el.matches(':modal')),true);
      assert.equal(await input.inputValue(),'Keep me');
      assert.equal(await dialog.locator('.dots-files button').count(),1);
      await input.fill('');
    }
    await input.press('Enter');
    await dialog.getByText('📎 файл.txt',{exact:true}).waitFor();
    assert.equal(uploads,1);
    await input.fill('My draft');
    await dialog.locator('.dots-back').click();
    await dialog.getByText('Other').click();
    await input.waitFor();
    assert.equal(await input.inputValue(),'');
    assert.ok(await settings.isHidden());
    await dialog.locator('p').waitFor();
    await dialog.locator('section').evaluate(el=>el.scrollTop=0);
    incoming = true;
    await page.evaluate(()=>document.dispatchEvent(new Event('visibilitychange')));
    await dialog.getByText('New message').waitFor();
    await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>resolve(true)))));
    assert.deepEqual(reads,['1']);
    const read = page.waitForRequest(r=>r.url().endsWith('/api/dots') && r.postDataJSON().action==='read');
    await dialog.locator('section').evaluate(el=>el.scrollTop=el.scrollHeight);
    assert.equal((await read).postDataJSON().id,'fresh');
    await dialog.locator('.dots-close').click();
    await prompt.fill('/dot');
    await prompt.press('Enter');
    await dialog.locator('p').waitFor();
    assert.equal(await input.inputValue(),'My draft');
    await input.press('Enter');
    await dialog.locator('.dots-retry').waitFor();
    await input.press('Enter');
    await dialog.getByText('My draft',{exact:true}).waitFor();
    assert.equal(sent.length,2);
    assert.ok(sent[0] && sent[0]===sent[1]);
    assert.ok(await dialog.evaluate(el=>el.scrollWidth<=el.clientWidth && el.getBoundingClientRect().right<=innerWidth));
    assert.deepEqual(errors,[]);
    console.log('Dots OK',width);
    await page.close();
  }
} finally { await browser.close(); }
