import {expect, test} from 'bun:test';
import {createDots} from '../dots-service';

const room = crypto.randomUUID().replaceAll('-', '');
const dot = {id:'sample~dot', display_name:'Example',scope:'shared'};
function fixture(preview = false, personal=false) {
  let paused=false;
  const uploads:any[] = [];
  const calls:string[] = [];
  const claims = {chatgpt_account_id:'account',chatgpt_user_id:'viewer'};
  const human = {account_user_id:'viewer'};
  const mock = async (url:string, init:RequestInit) => {
    const path = url.split('/backend-api/')[1];
    calls.push(path);
    expect(init.redirect).toBe('error');
    if (path.endsWith('/files')) {
      const file = (init.body as FormData).get("file") as File;
      uploads.push([file.name,await file.text()]);
      return Response.json({id:"uploaded"});
    }
    if (path.includes('/runtime/')) {
      paused=path.endsWith('/pause');
      return Response.json({status:"applied"});
    }
    const body = JSON.parse(String(init.body || '{}'));
    if (path.startsWith('tbo?')) return Response.json({items:[{...dot,...preview && {messaging_room_preview:{
      id:room, aeon_id:dot.id, members:[human,{aeon_id:dot.id,account_user_id:'bot'}],
      last_read_at:'2026-01-01T10:00:00Z',message_preview:{latest_item_timestamp:'2026-01-01T11:00:00Z'},
    }}},{id:'old',status:'deleting'}]});
    if (path === 'tbo/primary') return Response.json({profile:dot});
    if (path === 'tbo/sample~dot') return Response.json(personal?{...dot,scope:"personal",messaging_room_id:room,is_paused:paused}:dot);
    if (path === 'wham/accounts/check') return Response.json({accounts:[{id:'account',structure:'personal'}]});
    if (path === 'messaging/dots/sample~dot/dm') return Response.json({id:room});
    if (path === 'messaging/rooms/'+room) return Response.json({
      id:room, aeon_id:dot.id, membership_status:'active',members:[human,{aeon_id:dot.id,account_user_id:'bot'}],
    });
    if (path.endsWith('/read')) {
      expect(body).toEqual({last_read_at:'2026-01-01T11:00:00Z'});
      return new Response(null,{status:204});
    }
    if (preview && path.endsWith('/messages?limit=20')) return Response.json({items:[
      ['bot','09','old'],['viewer','10','mine'],['bot','11','new'],['bot','12','deleted']
    ].map(([account_user_id,h,id])=>({role:'user',id,account_user_id,content:{text:id},created_at:'2026-01-01T'+h+':00:00Z',deleted_at:id==='deleted'?'later':null}))});
    if (path.endsWith('/messages?limit=20')) return Response.json({items:[
      {role:'user',id:'1',account_user_id:'bot',content:{text:'Hello'}},
      {role:'user',id:'2',account_user_id:'other',content:{text:'ignored'}},
    ]});
    if (path.endsWith('/messages')) {
      if (!body.content.text) expect(body.content.attachments).toEqual([{type:'file',file_id:'uploaded'}]);
      expect(body.idempotency_token).toBe(body.request_id);
      return Response.json({...body,id:'3',account_user_id:'viewer'});
    }
    throw Error('unexpected path');
  };
  const dots = createDots(async()=>({authMethod:'chatgpt',authToken:'x.'+
    Buffer.from(JSON.stringify({'https://api.openai.com/auth':claims})).toString('base64url')+'.x'}),mock as any);
  return {dots,calls,human,claims,uploads};
}

test('shared DM is resolved only on open and bound to the signed-in user',async()=>{
  const {dots,calls,claims} = fixture();
  const {owner,dots:entries} = await dots({action:'list'});
  expect(entries).toEqual([{id:'sample~dot',name:'Example',shared:true,primary:true,unread:0}]);
  expect(calls.length).toBe(2);
  const {key} = await dots({action:'open',owner,id:'sample~dot'});
  const {messages} = await dots({action:'history',owner,key});
  expect(messages?.map(m=>m.text)).toEqual(['Hello']);
  const payload = {action:'send',owner,key,requestId:crypto.randomUUID(),text:'hello'};
  expect((await dots(payload)).message?.mine).toBe(true);
  claims.chatgpt_user_id = 'changed';
  await expect(dots(payload)).rejects.toMatchObject({status:409});
});

test('wrong viewer, arbitrary rooms and unsafe Dot IDs are rejected',async()=>{
  const {dots,human} = fixture();
  const {owner} = await dots({action:'list'});
  human.account_user_id = 'other';
  await expect(dots({action:'open',owner,id:'sample~dot'})).rejects.toMatchObject({status:403});
  await expect(dots({action:'open',owner,id:'..'})).rejects.toMatchObject({status:400});
  await expect(dots({action:'history',owner,key:room})).rejects.toMatchObject({status:409});
});

test('unread counts exclude mine, deleted and older messages and receipts use server timestamps',async()=>{
  const {dots,calls} = fixture(true);
  const {owner,dots:entries} = await dots({action:'list'});
  expect(entries[0].unread).toBe(1);
  expect(calls.some(p=>p.endsWith('/dm') || p.endsWith('/read'))).toBe(false);
  const {key} = await dots({action:'open',owner,id:dot.id});
  const read = {action:'read',owner,key,id:'new'};
  await expect(dots(read)).rejects.toMatchObject({status:409});
  await dots({action:'history',owner,key});
  await expect(dots({...read,id:'mine'})).rejects.toMatchObject({status:409});
  expect(await dots(read)).toEqual({ok:true});
});

import {activityOf} from '../dot-activity';
test('only attached activity is shown',()=>{
  const base={stream_state:'attached',is_active:false};
  expect(activityOf({...base,is_active:true})).toBe('working');
  expect(activityOf({...base,activity_status:{status_type:'Needs Input'}})).toBe('waiting');
  expect(activityOf({...base,turn_status:'failed'})).toBe('failed');
  expect(activityOf(base)).toBe('idle');
  expect(activityOf({is_active:true})).toBeNull();
});
test('uploaded files are scoped to one room session and support empty text',async()=>{
  const {dots,uploads}=fixture();
  const {owner}=await dots({action:'list'});
  const open={owner,action:'open',id:dot.id};
  const {key}=await dots(open);
  const {token}=await dots({action:'upload',owner,key,file:new File(['hello'],'file.txt')});
  expect(uploads).toEqual([['file.txt','hello']]);
  const send={owner,key,action:'send',text:'',tokens:[token],requestId:crypto.randomUUID()};
  expect((await dots(send)).message?.files).toBe(true);
  await expect(dots({...send,key:(await dots(open)).key})).rejects.toMatchObject({status:400});
  await expect(dots({...send,tokens:['uploaded']})).rejects.toMatchObject({status:400});
  await expect(dots({...send,tokens:[]})).rejects.toMatchObject({status:400});
  await expect(dots({owner,key,action:'runtime',operation:'pause'})).rejects.toMatchObject({status:403});
});
test('personal runtime actions verify state and only cycle an active Dot',async()=>{
  const {dots,calls}=fixture(false,true);
  const {owner}=await dots({action:'list'});
  const {key}=await dots({action:'open',owner,id:dot.id});
  const run=(operation:string)=>dots({action:'runtime',owner,key,operation});
  expect((await run('cycle')).paused).toBe(false);
  expect(calls.filter(p=>p.includes('/runtime/'))).toEqual(['tbo/sample~dot/runtime/pause','tbo/sample~dot/runtime/resume']);
  expect((await run('pause')).paused).toBe(true);
  await expect(run('cycle')).rejects.toMatchObject({status:409});
  expect((await run('resume')).paused).toBe(false);
});
