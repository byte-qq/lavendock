import assert from 'node:assert/strict';
import {mkdtempSync,writeFileSync,rmSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {chromium} from 'playwright';
import {launchOptions} from './browser-runtime.mjs';

const base=process.env.CODEX_WEBUI_TEST_URL||'http://127.0.0.1:8899';
const browser=await chromium.launch(launchOptions());
const root=mkdtempSync(join(tmpdir(),'lavendock-artifacts-'));
try{
  const page=await browser.newPage({viewport:{width:1920,height:1080}});
  const errors=[];
  page.on('pageerror',e=>errors.push(e.message));
  page.setDefaultTimeout(6000);
  await page.addInitScript(()=>{if(window===window.top)localStorage.setItem('codex-webui-locale','ru')});
  await page.goto(base,{waitUntil:'networkidle'});
  const wav=Buffer.alloc(8044);
  wav.write('RIFF');wav.writeUInt32LE(8036,4);wav.write('WAVEfmt ',8);wav.writeUInt32LE(16,16);
  wav.writeUInt16LE(1,20);wav.writeUInt16LE(1,22);wav.writeUInt32LE(8000,24);
  wav.writeUInt32LE(8000,28);wav.writeUInt16LE(1,32);wav.writeUInt16LE(8,34);wav.write('data',36);wav.writeUInt32LE(8000,40);
  writeFileSync(join(root,'sound.wav'),wav);
  writeFileSync(join(root,'bad.mp4'),'<html>');
  writeFileSync(join(root,'report.md'),'# Artifact result');
  let pdf='%PDF-1.4\n';
  const offsets=[];
  for(const body of ['<< /Type /Catalog /Pages 2 0 R >>','<< /Type /Pages /Kids [3 0 R] /Count 1 >>','<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 400] >>']){
    offsets.push(String(pdf.length).padStart(10,'0'));
    pdf+=offsets.length+' 0 obj\n'+body+'\nendobj\n';
  }
  pdf+='xref\n0 4\n0000000000 65535 f \n'+offsets.map(n=>n+' 00000 n \n').join('')+'trailer\n<< /Size 4 /Root 1 0 R >>\nstartxref\n'+pdf.length+'\n%%EOF\n';
  writeFileSync(join(root,'blank.pdf'),pdf);
  const endpoint=name=>base+'/api/files/preview?path='+encodeURIComponent(join(root,name));
  const range=await fetch(endpoint('sound.wav'),{headers:{range:'bytes=8-11'}});
  assert.equal(range.status,206);
  assert.equal(range.headers.get('content-range'),'bytes 8-11/8044');
  assert.equal(await range.text(),'WAVE');
  assert.equal((await fetch(endpoint('bad.mp4'))).status,404);
  assert.equal((await fetch(endpoint('sound.wav'),{headers:{range:'bytes=9000-'}})).status,416);
  await page.evaluate(root=>{
    const api=globalThis.__codexWebuiDebug;
    api.state.active={id:'results',cwd:root,turns:[]};
    api.syncTurnSnapshot({id:'turn',status:'completed',items:[
      {type:'userMessage',id:'u',content:[{type:'text',text:'[private](private.txt)'}]},
      {type:'fileChange',id:'f',status:'completed',changes:[{path:'report.md',kind:{type:'add'}},{path:'gone.txt',kind:{type:'delete'}}]},
      {type:'imageGeneration',id:'pic',savedPath:root+'/missing.png'},
      {type:'agentMessage',id:'a',text:'[Report]('+root+'/report.md) [Listen](sound.wav) [External](https://example.org/a.pdf)'}
    ]});
  },root);
  await page.click('#toggleSidePanel');
  await page.click('[data-side-panel-action=artifacts]');
  const rows=page.locator('.artifact-row');
  await rows.first().waitFor();
  assert.equal(await rows.count(),3);
  await rows.filter({hasText:'Файл недоступен'}).waitFor();
  await rows.filter({hasText:'report.md'}).locator('button').first().click();
  await page.getByRole('heading',{name:'Artifact result'}).waitFor();
  await page.keyboard.press('Escape');
  await rows.filter({hasText:'sound.wav'}).locator('button').first().click();
  await page.waitForFunction(()=>document.querySelector('#filePreview audio')?.duration===1);
  await page.keyboard.press('Escape');
  await page.waitForFunction(()=>!document.querySelector('#filePreview audio'));
  await rows.first().locator('button').last().click();
  await page.route('**/api/folders?*',route=>route.fulfill({json:{folders:[],files:['blank.pdf','sound.wav','bad.mp4'].map(name=>({name,path:join(root,name)}))}}));
  await page.click('#openSidePanelTab');
  await page.click('[data-side-panel-action=files]');
  await page.locator('.files-tree-file').filter({hasText:'blank.pdf'}).click();
  await page.locator('#filePreview iframe').waitFor();
  await page.waitForFunction(()=>document.querySelector('#filePreview iframe')?.contentDocument?.contentType==='application/pdf');
  await page.keyboard.press('Escape');
  await page.locator('.files-tree-file').filter({hasText:'bad.mp4'}).click();
  await page.getByText('Предпросмотр недоступен.',{exact:false}).waitFor();
  await page.keyboard.press('Escape');
  await page.click('#openSidePanelTab');
  await page.click('[data-side-panel-action=artifacts]');
  await rows.first().waitFor();
  await page.evaluate(()=>globalThis.__codexWebuiDebug.startNewTask());
  assert.equal(await rows.count(),0);
  assert.deepEqual(errors,[]);
}finally{
  await browser.close();
  rmSync(root,{recursive:true,force:true});
}
