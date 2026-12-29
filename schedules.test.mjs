import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join,dirname} from 'node:path';
import {scheduler} from './schedules.js';

function setup(t,daily=false){
  const home=mkdtempSync(join(tmpdir(),'lezi-job-'));
  t.after(()=>rmSync(home,{recursive:true,force:true}));
  const calls=[];
  const request=async(method,params)=>{calls.push({method,params});return {thread:{id:'test'}}};
  const start=()=>scheduler({home,root:home,request,ready:()=>true});
  const at=Date.now()+60000;
  const opts={action:'add',at,daily,zone:'Asia/Novosibirsk',cwd:home,prompt:'test',model:'test'};
  const jobs=start();
  const [{id}]=jobs.manage(opts);
  return {jobs,id,at,start,calls,opts};
}

test('restart and simultaneous ticks cannot duplicate a one-off turn',async t=>{
  const {jobs,at,start,calls,opts}=setup(t);
  const [{effort,access,...legacyJob}]=jobs.manage({action:'list'});
  writeFileSync(join(opts.cwd,'lezi-schedules.json'),JSON.stringify([legacyJob]));
  await jobs.tick(at-1);
  assert.equal(calls.length,0);
  await Promise.all([jobs.tick(at),jobs.tick(at)]);
  await start().tick(at+100000);
  assert.deepEqual(calls.map(x=>x.method),['thread/start','turn/start']);
  assert.equal(calls[0].params.sandbox,'read-only');
  assert.equal(calls[1].params.sandboxPolicy.type,'readOnly');
  assert.equal(calls[1].params.effort,undefined);
  jobs.completed({threadId:'test',turn:{status:'completed'}});
  assert.equal(start().manage({action:'list'})[0].status,'Готово');
});
test('scheduled runs apply saved effort and access after restart',async t=>{
  const {jobs,id,start,calls,opts}=setup(t);
  jobs.manage({action:'remove',id});
  jobs.manage({...opts,effort:'high',access:'workspace-write'});
  jobs.manage({...opts,effort:'low',access:'danger-full-access'});
  await start().tick(opts.at);
  assert.equal(calls[0].params.sandbox,'workspace-write');
  assert.deepEqual(calls[1].params.sandboxPolicy,{type:'workspaceWrite',writableRoots:[opts.cwd],
    networkAccess:false,excludeTmpdirEnvVar:true,excludeSlashTmp:true});
  assert.equal(calls[1].params.effort,'high');
  assert.equal(calls[2].params.sandbox,'danger-full-access');
  assert.deepEqual(calls[3].params.sandboxPolicy,{type:'dangerFullAccess'});
  assert.equal(calls[3].params.effort,'low');
  assert.ok(calls.every(({params})=>params.approvalPolicy==='never'));
});
test('daily repeats once per local date and respects pause and deletion',async t=>{
  const {jobs,id,at,calls}=setup(t,true);
  await jobs.tick(at);await jobs.tick(at);
  await jobs.tick(at+86400000);
  assert.equal(calls.length,4);
  jobs.manage({action:'toggle',id});
  await jobs.tick(at+2*86400000);
  assert.equal(calls.length,4);
  assert.deepEqual(jobs.manage({action:'remove',id}),[]);
});
test('rejects invalid times, unknown zones and external directories',t=>{
  const {jobs,opts}=setup(t);
  for(const patch of [{at:1},{zone:'invalid'},{cwd:dirname(opts.cwd)},{access:'on-request'},{effort:{value:'high'}}])
    assert.throws(()=>jobs.manage({...opts,...patch}));
});
