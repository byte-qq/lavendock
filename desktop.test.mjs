import {test} from 'node:test';
import assert from 'node:assert/strict';
import {setTimeout as wait} from 'node:timers/promises';
import {desktop} from './desktop.js';
import {mkdtempSync,readFileSync,writeFileSync,rmSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {createPreferences} from './preferences.js';
test('FIFO, concurrent adds, interrupt, cancellation and send error',async()=>{
  let active=true,fail=false;
  const sent=[];
  const {queue,completed}=desktop({broadcast(){},async request(method,p){
    if(method==='thread/read')return {thread:{status:{type:active?'active':'idle'}}};
    assert.equal(method,'turn/start');
    assert.equal(p.threadId,'t');
    if(fail)throw Error('offline');
    active=true;sent.push(p.input[0].text);
  }});
  const call=(action,id,text)=>queue({threadId:'t',action,id,params:{input:[{text}]}});
  const finish=status=>{active=false;completed({threadId:'t',turn:{status}})};
  for(const text of ['one','two','three'])await call('add',null,text);
  await wait(210);assert.deepEqual(sent,[]);
  const rows=await call();await call('remove',rows[1].id);
  finish('completed');await wait(300);assert.deepEqual(sent,['one']);
  finish('interrupted');await wait(320);
  assert.equal((await call())[0].status,'paused');
  fail=true;await call('resume',rows[2].id);await wait(100);
  assert.equal((await call())[0].status,'uncertain');
  fail=false;await call('resume',rows[2].id);await wait(100);
  assert.deepEqual(sent,['one']);
  await call('remove',rows[2].id);await call('add',null,'three');await wait(200);
  assert.deepEqual(sent,['one','three']);assert.deepEqual(await call(),[]);
});

test('persisted queue reopens paused and ambiguous sends cannot be replayed',async()=>{
  const home=mkdtempSync(join(process.platform==='win32'?process.cwd():tmpdir(),'.queue-test-'));
  try{
    let active=true;
    const sent=[];
    const options={home,broadcast(){},async request(method,p){
      if(method==='thread/read')return {thread:{status:{type:active?'active':'idle'}}};
      sent.push(p.input[0].text);
    }};
    const first=desktop(options);
    await first.queue({threadId:'t',action:'add',params:{input:[{text:'first'}]}});
    await wait(200);
    const file=join(home,'lezi-queue.json');
    const entries=JSON.parse(readFileSync(file,'utf8'));
    assert.equal(entries[0][1][0].status,'waiting');
    const second=desktop(options);
    assert.equal((await second.queue({threadId:'t'}))[0].status,'paused');
    entries[0][1][0].status='sending';
    writeFileSync(file,JSON.stringify(entries));
    const third=desktop(options);
    const [row]=await third.queue({threadId:'t'});
    assert.equal(row.status,'uncertain');
    await third.queue({threadId:'t',action:'resume',id:row.id});
    await wait(200);
    assert.deepEqual(sent,[]);
    assert.equal((await third.queue({threadId:'t'}))[0].status,'uncertain');
    await third.queue({threadId:'t',action:'remove',id:row.id});
    assert.deepEqual(JSON.parse(readFileSync(file,'utf8')),[]);
  }finally{rmSync(home,{recursive:true,force:true})}
});

test('an image-only queued message survives a restart and reaches turn/start',async()=>{
  const home=mkdtempSync(join(process.platform==='win32'?process.cwd():tmpdir(),'.queue-test-'));
  try{
    let active=true;
    const image={type:'localImage',path:join(home,'shot.png')};
    const sent=[];
    const options={home,broadcast(){},async request(method,params){
      if(method==='thread/read')return {thread:{status:{type:active?'active':'idle'}}};
      assert.equal(method,'turn/start');
      sent.push(params.input);
    }};
    const first=desktop(options);
    const [queued]=await first.queue({threadId:'t',action:'add',params:{input:[image]}});
    assert.equal(queued.text,'shot.png');
    await wait(200);
    const restarted=desktop(options);
    assert.equal((await restarted.queue({threadId:'t'}))[0].status,'paused');
    active=false;
    await restarted.queue({threadId:'t',action:'resume',id:queued.id});
    await wait(120);
    assert.deepEqual(sent,[[image]]);
    assert.deepEqual(await restarted.queue({threadId:'t'}),[]);
  }finally{rmSync(home,{recursive:true,force:true})}
});

test('preferences survive restart and imports cannot overwrite another device’s choices',()=>{
  const home=mkdtempSync(join(process.platform==='win32'?process.cwd():tmpdir(),'.preferences-test-'));
  try{
    const notifications=[],options={home,broadcast:event=>notifications.push(event)};
    const first=createPreferences(options),second=createPreferences(options);
    const original={model:'gpt-6.1-terra',reasoningEffort:'medium'};
    const changed={model:'gpt-6.2-sol',reasoningEffort:'high'};
    first({action:'import',entries:[['one',{pinned:true,model:original}]]});
    second({action:'pin',threadId:'one',pinned:false});
    first({action:'model',threadId:'one',model:changed});
    second({action:'import',entries:[['one',{pinned:true,model:original}],['two',{pinned:true}]]});
    const restarted=createPreferences(options);
    assert.deepEqual(restarted({}).entries,[['one',{pinned:false,model:changed}],['two',{pinned:true}]]);
    restarted({action:'forget',threadId:'one'});
    first({action:'import',entries:[['one',{pinned:true,model:original}]]});
    assert.deepEqual(new Map(second({}).entries).get('one'),{pinned:false,model:null});
    assert.equal(notifications.at(-1).payload.method,'desktop/preferences');
    assert.throws(()=>first({action:'model',threadId:'two',model:{model:''}}));
  }finally{rmSync(home,{recursive:true,force:true})}
});

test('message times ignore tool updates, bound journal reads and refresh changed files',async()=>{
  const root=mkdtempSync(join(tmpdir(),'timeline-'));
  try{
    const path=join(root,'thread.jsonl'),paths=new Map([['chat',path],['other',join(root,'..','outside')]]);
    const api=desktop({root:()=>root,safe:join});
    const line=(type,n)=>JSON.stringify({type:'event_msg',timestamp:new Date(n).toISOString(),payload:{type}})+'\n';
    writeFileSync(path,line('user_message',1000)+line('token_count',2000));
    assert.deepEqual(await api.messageTimes({ids:['chat','other','absent']},paths),{chat:1000});
    writeFileSync(path,line('agent_message',3000)+'{');
    assert.deepEqual(await api.messageTimes({ids:['chat']},paths),{chat:3000});
    writeFileSync(path,line('user_message',4000)+'x'.repeat(140000));
    assert.deepEqual(await api.messageTimes({ids:['chat']},paths),{chat:null});
    await assert.rejects(api.messageTimes({ids:Array(41)},paths));
  }finally{rmSync(root,{recursive:true})}
});

test('inspect describes the current agent, its parent and direct children only',async()=>{
  const threads=[{id:'p'},{id:'a',parentThreadId:'p'},{id:'b',parentThreadId:'a'}];
  const api=desktop({request:async(method,params)=>{
    if(method==='thread/list')return {data:threads};
    if(method==='thread/read'){
      assert.equal(params.includeTurns,false);
      return {thread:threads.find(t=>t.id===params.threadId)};
    }
    return {data:[]};
  }});
  const result=await api.inspect({threadId:'a'});
  assert.equal(result.parent.threadId,'p');
  assert.equal(result.current.parentThreadId,'p');
  assert.deepEqual(result.agents.map(c=>[c.threadId,c.parentThreadId]),[['b','a']]);
  threads.shift();
  assert.equal((await api.inspect({threadId:'a'})).parent.status,'notFound');
});
