export function desktopUI({state,rpc,renderThreads,renderSideTasks,updateEfforts,syncModelLabel,toast}){
  const $=s=>document.querySelector(s);
  function node(tag,text,cls){
    const e=document.createElement(tag);e.className=cls||'';e.textContent=text;return e;
  }
  const get=(key,fallback)=>{try{return JSON.parse(localStorage.getItem('lezi:'+key))??fallback}catch{return fallback}};
  const set=(key,v)=>localStorage.setItem('lezi:'+key,JSON.stringify(v));
  const pins=new Set(get('pins',[]));
  let older=[],results=[],timer,seq=0,note='',requestId=0;
  let preferenceRevision=-1,preferenceSync=null,writeChain=Promise.resolve(),pinLoadId=0;
  const pendingModels=new Map();
  function applyPreferences(snapshot){
    if(!Array.isArray(snapshot?.entries)||snapshot.revision<=preferenceRevision)return;
    preferenceRevision=snapshot.revision;
    pins.clear();
    for(const [id,value] of snapshot.entries){
      if(value.pinned===true)pins.add(id);
      if(value.model===null)localStorage.removeItem('lezi:model:'+id);
      else if(value.model)set('model:'+id,value.model);
    }
    set('pins',[...pins]);
    if(state.active)restore();renderThreads();void loadPins();
  }
  function syncPreferences(){
    if(preferenceSync)return preferenceSync;
    preferenceSync=(async()=>{
      if(!get('preferences-migrated',false)){
        const entries=new Map([...pins].map(id=>[id,{pinned:true}]));
        for(let i=0;i<localStorage.length;i++){
          const key=localStorage.key(i);
          if(!key?.startsWith('lezi:model:'))continue;
          const id=key.slice('lezi:model:'.length),model=get('model:'+id,null);
          if(model)entries.set(id,{...entries.get(id),model});
        }
        const rows=[...entries];
        for(let i=0;i<rows.length;i+=100){
          const result=await rpc('host/preferences',{action:'import',entries:rows.slice(i,i+100)});
          if(result.skippedPins)toast(`Не импортировано закреплений: ${result.skippedPins} (лимит 100)`);
        }
        set('preferences-migrated',true);
      }
      applyPreferences(await rpc('host/preferences',{}));
    })().finally(()=>{preferenceSync=null});
    return preferenceSync;
  }
  function writePreferences(params){
    const operation=writeChain.then(async()=>{
      if(preferenceSync)await preferenceSync;
      else if(preferenceRevision<0)await syncPreferences();
      applyPreferences(await rpc('host/preferences',params));
    });
    writeChain=operation.catch(()=>{});
    return operation;
  }
  async function loadPins(){
    const loadId=++pinLoadId;
    const ids=[...pins].filter(id=>!state.threads.some(x=>x.id===id));
    let rows=[];
    if(ids.length)try{rows=(await rpc('host/search',{ids})).data}catch{if(loadId===pinLoadId)toast('Не удалось загрузить закреплённые чаты')}
    if(loadId!==pinLoadId)return;
    older=rows;
    renderThreads();
  }
  function forget(id){
    pins.delete(id);set('pins',[...pins]);
    older=older.filter(t=>t.id!==id);results=results.filter(t=>t.id!==id);
    localStorage.removeItem('lezi:model:'+id);
    return writePreferences({action:'forget',threadId:id}).catch(()=>toast('Не удалось удалить настройки чата на сервере'));
  }
  async function toggle(id){
    if(preferenceRevision<0)await syncPreferences();
    await writePreferences({action:'pin',threadId:id,pinned:!pins.has(id)});
  }
  function search(){
    const q=$('#threadSearch').value.trim(),key=++seq;
    clearTimeout(timer);results=[];note=q?'Ищу в переписке…':'';renderThreads();
    if(!q)return;
    timer=setTimeout(async()=>{
      try{
        const res=await rpc('host/search',{query:q});
        if(key!==seq)return;
        results=res.data;
        note=res.more?'Первые 100 совпадений':res.skipped?'Пропущено чатов — '+res.skipped:'';
      }catch{if(key===seq)note='Поиск недоступен'}
      if(key===seq)renderThreads();
    },300);
  }
  function threads(q){
    const rows=new Map(state.threads.map(x=>[x.id,x]));
    for(const t of older)if(pins.has(t.id)&&!rows.has(t.id))rows.set(t.id,t);
    if(q)for(const t of results)rows.set(t.id,{...t,...rows.get(t.id),snippet:t.snippet,matched:true});
    if(q&&state.active){
      const snippets=$('#conversation').querySelectorAll('.user-message,.message-text');
      for(const el of snippets){
        const text=el.textContent,i=text.toLowerCase().indexOf(q);
        if(i<0)continue;
        rows.set(state.active.id,{...state.active,matched:true,snippet:text.slice(Math.max(0,i-32),i+q.length+65)});
        break;
      }
    }
    if(q&&note)$('#threadList').append(node('div',note,'lx-note'));
    return [...rows.values()];
  }
  function save(){
    if(!state.active||!state.selectedModel)return;
    const id=state.active.id,model={model:state.selectedModel,reasoningEffort:$('#effortSelect').value};
    pendingModels.set(id,model);
    set('model:'+id,model);
    void writePreferences({action:'model',threadId:id,model}).catch(()=>toast('Не удалось сохранить модель на сервере')).finally(()=>{
      if(pendingModels.get(id)===model)pendingModels.delete(id);
    });
  }
  function restore(){
    const t=state.active,choice=t?(pendingModels.get(t.id)||get('model:'+t.id,t)):null;
    const model=[choice?.model,localStorage.getItem('codex-webui-model'),state.selectedModel].find(m=>state.models.some(x=>x.model===m));
    if(!model)return;
    state.selectedModel=model;updateEfforts();const e=$('#effortSelect');
    if(choice?.model===model&&[...e.options].some(o=>o.value===choice.reasoningEffort))e.value=choice.reasoningEffort;
    syncModelLabel();
  }
  const totals=new Map();
  function tokens(){
    const id=state.active?.id,t=state.tokenUsage.get(id)?.total||totals.get(id);
    const el=$('#lxTokens'),chip=$('#lxCount');
    el.replaceChildren();chip.hidden=!t;
    if(!t){el.textContent='Данных о расходе пока нет';return}
    const fmt=n=>Number(n).toLocaleString('ru-RU');
    const total=t.totalTokens??t.total_tokens;
    chip.textContent=Intl.NumberFormat('ru',{notation:'compact',maximumFractionDigits:1}).format(total)+' ток.';
    chip.title='Суммарный расход с кэшем — '+fmt(total)+' токенов. Открыть сводку';
    chip.onclick=()=>{if($('#summaryPanel').hidden)$('#toggleSummaryPanel').click();el.scrollIntoView({block:'nearest'})};
    for(const [label,n] of [['За сессию',total],['Вход',t.inputTokens??t.input_tokens],['Из них в кэше',t.cachedInputTokens??t.cached_input_tokens],['Выход',t.outputTokens??t.output_tokens],['Из них рассуждения',t.reasoningOutputTokens??t.reasoning_output_tokens]]){
      if(n==null)continue;
      const row=node('div',label);row.append(node('span',fmt(n)));el.append(row);
    }
  }
  let refreshTimer;
  async function inspect(){
    const threadId=state.active?.id,key=++requestId;
    if(!threadId)return;
    try{
      const data=await rpc('host/inspect',{threadId});
      if(key!==requestId||threadId!==state.active?.id)return;
      if(data.tokens)totals.set(threadId,data.tokens);
      for(const a of data.agents){
        const prev=state.sideTasks.get(a.threadId)||{};
        state.sideTasks.set(a.threadId,{...prev,...a,agentPath:a.agentPath||prev.agentPath,prompt:a.prompt||prev.prompt,status:a.status==='idle'&&prev.status&&prev.status!=='running'?prev.status:a.status});
      }
      tokens();renderSideTasks();
    }catch{if(key===requestId&&threadId===state.active?.id&&!totals.has(threadId)&&!state.tokenUsage.has(threadId))$('#lxTokens').textContent='Не удалось прочитать статистику'}
  }
  function refresh(){
    clearTimeout(refreshTimer);refreshTimer=setTimeout(inspect,500);
  }
  setInterval(()=>{if(!document.hidden&&state.active&&(!$('#summaryPanel').hidden||!$('#sideTaskPanel').hidden||[...state.sideTasks.values()].some(t=>['pendingInit','running'].includes(t.status))))refresh()},10000);
  function queue(threadId,items){
    if(threadId!==state.active?.id)return;
    const box=$('#lxQueue');box.replaceChildren();
    for(const [index,item] of items.entries()){
      const r=node('div',''),label=node('span',({waiting:'В очереди',sending:'Отправка',paused:'Пауза',failed:'Ошибка запуска',uncertain:'Проверь историю — отправка могла состояться'})[item.status]+' · '+item.text);
      label.title=item.model+' · '+item.text;r.append(label);
      function action(text,action){
        const b=node('button',text);b.type='button';
        b.onclick=async()=>{try{await rpc('host/queue',{threadId,id:item.id,action})}catch(e){toast(e.message)}};
        r.append(b);
      }
      if(!index&&['failed','paused'].includes(item.status))action('Продолжить','resume');
      if(item.status!=='sending')action('Убрать','remove');
      box.append(r);
    }
  }
  function enter(){
    restore();tokens();$('#lxQueue').replaceChildren();renderSideTasks();
    const threadId=state.active?.id;
    if(threadId){
      rpc('host/queue',{threadId}).then(rows=>queue(threadId,rows)).catch(()=>toast('Очередь недоступна'));
      void inspect();
    }
  }
  return {pins,forget,toggle,loadPins,threads,search,save,restore,enter,queue,tokens,refresh,syncPreferences,applyPreferences};
}
