import {createReadStream,readFileSync,existsSync,writeFileSync,renameSync,unlinkSync} from 'node:fs';
import {open,stat} from 'node:fs/promises';
import {basename,join,relative,resolve} from 'node:path';
import {createInterface} from 'node:readline';
import {randomUUID} from 'node:crypto';

export function desktop({request,root,safe,broadcast,home,validateImages}){
  const cache=new Map(),queues=new Map();
  const queueFile=home&&join(home,'lezi-queue.json');
  let queueStorageError=null;
  if(queueFile&&existsSync(queueFile)){
    try{
      for(const [threadId,rows] of JSON.parse(readFileSync(queueFile,'utf8'))){
        queues.set(threadId,rows.map(row=>({id:row.id,params:row.params,status:['sending','uncertain'].includes(row.status)?'uncertain':'paused'})));
      }
    }catch(error){queueStorageError=error;console.error('Could not restore message queue',error)}
  }
  function persistQueue(){
    if(queueStorageError)throw Error('Хранилище очереди недоступно');
    if(!queueFile)return;
    const temporary=queueFile+'.'+randomUUID();
    try{
      const entries=[...queues].map(([id,rows])=>[id,rows.map(({id,params,status})=>({id,params,status}))]);
      writeFileSync(temporary,JSON.stringify(entries),{mode:0o600,flag:'wx',flush:true});
      renameSync(temporary,queueFile);
    }catch(error){
      queueStorageError=error;
      try{unlinkSync(temporary)}catch{}
      console.error('Could not persist message queue',error);
      throw Error('Не удалось сохранить очередь. Отправка остановлена');
    }
  }
  let bytes=0;
  function journal(thread){
    if(!thread.path)return;
    const child=relative(root(),resolve(thread.path));
    if(child&&!child.startsWith('..'))return safe(root(),child);
  }
  const timeCache=new Map();
  async function messageTimes({ids},paths){
    if(!Array.isArray(ids)||ids.length>40)throw Error('Invalid thread batch');
    const times={};
    for(const id of new Set(ids)){
      if(typeof id!=='string')continue;
      try{
        const file=journal({path:paths.get(id)});
        if(!file)continue;
        const {size,mtimeMs}=await stat(file);
        const key=file+':'+mtimeMs+':'+size;
        if(timeCache.get(id)?.key!==key){
          const handle=await open(file,'r');
          let time=null;
          try{
            const tail=Buffer.alloc(Math.min(size,128*1024));
            const {bytesRead}=await handle.read(tail,0,tail.length,size-tail.length);
            for(const line of tail.toString('utf8',0,bytesRead).split('\n').reverse()){
              if(!line.includes('event_msg'))continue;
              let e;try{e=JSON.parse(line)}catch{continue}
              const p=e.payload;
              if(e.type!=='event_msg'||!(['user_message','agent_message'].includes(p?.type)||
                (p?.type==='item_completed'&&['UserMessage','AgentMessage'].includes(p.item?.type))))continue;
              const ms=Date.parse(e.timestamp);
              if(Number.isFinite(ms)){time=ms;break}
            }
          }finally{await handle.close()}
          if(timeCache.size>=1000)timeCache.delete(timeCache.keys().next().value);
          timeCache.set(id,{key,time});
        }
        times[id]=timeCache.get(id).time;
      }catch{ /* A journal may disappear during refresh. */ }
    }
    return times;
  }
  async function history(thread){
    const file=journal(thread);
    if(!file)return {};
    const {size,mtimeMs}=await stat(file),key=file+':'+mtimeMs+':'+size;
    if(cache.has(key))return cache.get(key);
    const messages=[];
    let tokens=null,weight=0;
    for await(const line of createInterface({input:createReadStream(file),crlfDelay:Infinity})){
      if(!line.includes('event_msg'))continue;
      let e;try{e=JSON.parse(line)}catch{continue}
      if(e.type!=='event_msg')continue;
      const p=e.payload,item=p?.item;
      if(p?.type==='token_count'&&p.info?.total_token_usage)tokens=p.info.total_token_usage;
      const text=p?.type==='item_completed'&&['UserMessage','AgentMessage'].includes(item?.type)
        ? item.content?.map(c=>c.text||'').join(' ')
        : ['user_message','agent_message'].includes(p?.type)?p.message:null;
      if(text){messages.push(text);weight+=text.length*2}
    }
    const result={messages,tokens,weight};
    if(weight<16000000){
      while(cache.size&&(bytes+weight>16000000||cache.size>=250)){
        const oldest=cache.keys().next().value;
        bytes-=cache.get(oldest).weight;cache.delete(oldest);
      }
      if(!cache.has(key)){cache.set(key,result);bytes+=weight}
    }
    return result;
  }
  async function list(params,visit){
    let cursor=null;
    do{
      const page=await request('thread/list',{limit:100,cursor,...params});
      for(const thread of page.data)if(await visit(thread))return;
      cursor=page.nextCursor;
    }while(cursor);
  }
  let searching=0;
  async function search({query='',ids=[]}){
    if(typeof query!=='string'||query.length>256||!Array.isArray(ids)||ids.length>100)throw Error('Некорректный поиск');
    const q=query.trim().toLowerCase(),data=[];
    if(!q&&!ids.length)return {data};
    if(searching>=3)throw Error('Поиск занят. Повтори через несколько секунд');
    searching++;
    let skipped=0;
    try{
      await list({sortKey:'recency_at'},async t=>{
        let snippet='';
        if(q){
          try{
            for(const msg of (await history(t)).messages||[]){
              const i=msg.toLowerCase().indexOf(q);
              if(i!==-1){snippet=(i>32?'…':'')+msg.slice(Math.max(0,i-32),i+q.length+65).replace(/\s+/g,' ');break}
            }
          }catch{skipped++}
          if(!snippet&&![t.name,t.preview,t.cwd].some(x=>x?.toLowerCase().includes(q)))return;
        }else if(!ids.includes(t.id))return;
        data.push({...t,snippet,turns:[]});
        return data.length>=(q?101:ids.length);
      });
      return {data:data.slice(0,100),more:data.length>100,skipped};
    }finally{searching--}
  }
  async function inspect({threadId}){
    const {thread}=await request('thread/read',{threadId,includeTurns:false});
    const agents=[];
    await list({sourceKinds:['subAgent','subAgentThreadSpawn','subAgentReview','subAgentCompact','subAgentOther']},async t=>{
      if(t.parentThreadId!==threadId)return;
      const active=t.status?.type==='active';
      let status=active?'running':t.status?.type==='systemError'?'errored':'idle';
      if(!active&&agents.length<20){
        try{
          const last=(await request('thread/turns/list',{threadId:t.id,limit:1,sortDirection:'desc'})).data[0];
          if(last)status=({failed:'errored',inProgress:'running'})[last.status]||last.status;
        }catch{}
      }
      agents.push({threadId:t.id,parentThreadId:t.parentThreadId,agentPath:t.agentNickname||t.agentRole||t.agentPath,model:t.model,status,prompt:t.preview});
    });
    const describe=t=>({threadId:t.id,parentThreadId:t.parentThreadId,agentPath:t.agentNickname||t.agentRole||t.name||t.id,status:t.status?.type==='active'?'running':'idle'});
    let parent;
    if(thread.parentThreadId){
      try{parent=describe((await request('thread/read',{threadId:thread.parentThreadId,includeTurns:false})).thread)}
      catch{parent={threadId:thread.parentThreadId,status:'notFound'}}
    }
    return {agents,current:describe(thread),parent,tokens:(await history(thread)).tokens};
  }
  function notify(id){
    broadcast({type:'codex/notification',payload:{method:'desktop/queue',params:{threadId:id,items:view(id)}}});
  }
  const view=id=>(queues.get(id)||[]).map(({id,params,status})=>({id,text:params.input.map(entry=>entry.type==='localImage'?basename(entry.path):entry.text).join(' · '),model:params.model,status}));
  async function drain(id){
    if(queueStorageError)return;
    const rows=queues.get(id),head=rows?.[0];
    if(head?.status!=='waiting')return;
    if(head.checking)return;head.checking=true;
    try{
      let {thread}=await request('thread/read',{threadId:id,includeTurns:false});
      if(rows[0]===head&&head.status==='waiting'&&thread.status?.type==='notLoaded'){
        ({thread}=await request('thread/resume',{threadId:id,excludeTurns:true}));
      }
      if(rows[0]!==head||head.status!=='waiting'||thread.status?.type==='active')return;
      if(thread.status?.type!=='idle')throw Error('Thread unavailable');
      validateImages?.(head.params.input);
      head.status='sending';persistQueue();notify(id);await request('turn/start',head.params);
      rows.shift();
      if(!rows.length)queues.delete(id);
      persistQueue();
    }catch{
      if(head.status==='sending')head.status='uncertain';
      else if(head.status!=='paused')head.status='failed';
      if(!queueStorageError)try{persistQueue()}catch{}
    }
    finally{head.checking=false;if(head.status!=='waiting')notify(id)}
  }
  function completed({threadId,turn}){
    const rows=queues.get(threadId);
    if(!rows?.length)return;
    if(turn?.status!=='completed'){
      for(const r of rows)if(r.status==='waiting')r.status='paused';
      try{persistQueue()}catch{}
      notify(threadId);
    }else setTimeout(()=>drain(threadId),250);
  }
  async function queue({threadId,action,id,params}){
    if(queueStorageError)throw Error('Хранилище очереди недоступно');
    if(!threadId||typeof threadId!=='string')throw Error('Выбери чат');
    const rows=queues.get(threadId)||[],i=rows.findIndex(x=>x.id===id);
    if(action==='add'){
      const input=params?.input;
      if(!Array.isArray(input))throw Error('Сообщение пустое');
      const text=input[0]?.text;
      const images=input.filter(entry=>entry?.type==='localImage');
      if(rows.length>=20||(text!=null&&(typeof text!=='string'||text.length>100000)))throw Error('До 20 сообщений по 100 000 символов');
      const content=typeof text==='string'&&text.trim()?[{type:'text',text,text_elements:[]},...images]:images;
      if(!content.length)throw Error('Сообщение пустое');
      validateImages?.(content);
      rows.push({id:randomUUID(),params:{...params,threadId,input:content},status:'waiting'});
      queues.set(threadId,rows);
      persistQueue();
      setTimeout(()=>drain(threadId),150);
    }else if(action==='remove'&&i>=0&&rows[i].status!=='sending'){
      rows.splice(i,1);
      if(!rows.length)queues.delete(threadId);
      else if(i===0)rows[0].status='paused';
      persistQueue();
    }else if(action==='resume'&&i===0&&['paused','failed'].includes(rows[0].status)){
      rows[0].status='waiting';persistQueue();setTimeout(()=>drain(threadId),50);
    }
    if(action)notify(threadId);
    return view(threadId);
  }
  setInterval(()=>{for(const id of queues.keys())void drain(id)},5000).unref();
  let changing=false;
  async function mcp({action,name,url,enabled}){
    const file=join(root(),'..','config.toml');
    const servers=(existsSync(file)?Bun.TOML.parse(readFileSync(file,'utf8')).mcp_servers:null)||{};
    if(!action)return Object.entries(servers).map(([name,s])=>({name,enabled:s.enabled!==false}));
    if(changing||!/^[-a-zA-Z0-9_]{1,64}$/.test(name)||['__proto__','prototype','constructor','codex_apps'].includes(name))throw Error('Проверь имя сервера');
    const exists=Object.hasOwn(servers,name);
    let keyPath='mcp_servers.'+name,value;
    if(action==='add'&&!exists){
      const u=new URL(url);
      if(!['http:','https:'].includes(u.protocol)||u.username||u.password||u.search||u.hash)throw Error('Нужен HTTP(S) URL без паролей и параметров');
      value={url:u.href,enabled:true};
    }else if(action==='toggle'&&exists&&typeof enabled==='boolean'){keyPath+='.enabled';value=enabled}
    else if(action==='remove'&&exists)value=null;
    else throw Error('Проверь имя и конфигурацию сервера');
    changing=true;
    try{
      await request('config/value/write',{keyPath,value,mergeStrategy:'replace'});
      await request('config/mcpServer/reload',{});
      return {};
    }finally{changing=false}
  }
  return {search,inspect,messageTimes,queue,completed,mcp};
}
