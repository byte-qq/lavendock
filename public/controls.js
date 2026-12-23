export function controls({desk,rpc, openSettings, refreshThreadList, state, titleOf, startNewTask, renderThreads, renderHeader, deleteThread, currentComposerCwd, toast, openThread, closeSettings}) {
  const node=(tag,text,cls)=>{
    const el=document.createElement(tag);
    if(text!=null)el.textContent=text;
    if(cls)el.className=cls;
    return el;
  };
  function button(label,fn,cls=''){
    const b=node('button',label,'lx-btn '+cls);
    b.type='button';
    b.onclick=async()=>{
      b.disabled=true;
      try{await fn()}catch(e){toast(e.message||'Ошибка запроса')}
      finally{b.disabled=false}
    };
    return b;
  }
  function chat(thread,anchor) {
    document.querySelector('.lx-menu')?.remove();
    const menu=node('dialog',null,'lx-menu');
    document.body.append(menu);
    menu.onclose=()=>menu.remove();
    menu.onclick=e=>{if(e.target===menu)menu.close()};
    function action(label,fn,cls){
      menu.append(button(label,()=>{menu.close();return fn()},cls));
    }
    action(desk.pins.has(thread.id)?'Открепить':'Закрепить',()=>desk.toggle(thread.id));
    action('Создать ветку',async()=>{
      if(thread.status?.type==='active')throw Error('Дождись завершения задачи');
      const {thread:fork}=await rpc('thread/fork',{threadId:thread.id,excludeTurns:true});
      await refreshThreadList();
      await openThread(fork.id,fork);
      toast('Создана отдельная ветка чата');
    });
    action('Сжать контекст',async()=>{
      if(thread.status?.type==='active')throw Error('Дождись завершения задачи');
      if(thread.status?.type==='notLoaded')await rpc('thread/resume',{threadId:thread.id,excludeTurns:true});
      await rpc('thread/compact/start',{threadId:thread.id});
      toast('Запущено сжатие контекста');
    });
    action('Переименовать',async()=>{
      const name=prompt('Название чата',titleOf(thread))?.trim();
      if(!name || name===titleOf(thread))return;
      await rpc('thread/name/set',{threadId:thread.id,name});
      thread.name=name;
      if(state.active?.id===thread.id)state.active.name=name;
      renderThreads();renderHeader();await refreshThreadList();
    });
    action('В архив',async()=>{
      if(thread.status?.type==='active')throw Error('Дождись завершения задачи');
      await rpc('thread/archive',{threadId:thread.id});if(desk.pins.has(thread.id))try{await desk.toggle(thread.id)}catch(error){toast(error.message)}if(document.querySelector('#threadSearch').value)desk.search();
      if(state.active?.id===thread.id)startNewTask();
      await refreshThreadList();toast('Чат в архиве');
    });
    action('Открыть архив',()=>openSettings('data-controls'));
    action('Удалить',()=>deleteThread(thread),'lx-danger');
    const r=anchor.getBoundingClientRect();
    const scale=Number(getComputedStyle(document.documentElement).zoom)||1;
    menu.showModal();
    menu.style.left=Math.max(6,Math.min(innerWidth/scale-menu.offsetWidth-6,r.right/scale-menu.offsetWidth))+'px';
    menu.style.top=Math.max(6,Math.min(innerHeight/scale-menu.offsetHeight-6,r.bottom/scale+4))+'px';
  }
  function row(parent,title,details,...actions){
    const r=node('div',null,'lx-row'),copy=node('div');
    copy.dataset.i18nIgnore='';
    copy.append(node('strong',title),node('small',details));
    r.append(copy,...actions);parent.append(r);return r;
  }
  function schedules(box,jobs,reload) {
    const zone=Intl.DateTimeFormat().resolvedOptions().timeZone;
    const cwd=currentComposerCwd()||state.config.defaultCwd;
    const model=state.selectedModel;
    const run=async params=>{await rpc('host/schedules',params);reload()};
    const form=node('form',null,'lx-form');
    const text=node('textarea'); text.placeholder='Что поручить Codex?';text.required=true;text.maxLength=12000;
    const date=node('input');date.type='datetime-local';date.required=true;
    const next=new Date(Date.now()+3600000);
    date.value=new Date(next.getTime()-next.getTimezoneOffset()*60000).toISOString().slice(0,16);
    const repeat=node('select');
    repeat.append(new Option('Один раз','once'),new Option('Ежедневно','daily'));
    const submit=node('button','Запланировать','lx-btn lx-primary');
    const field=(title,input)=>{const label=node('label',title);label.append(input);form.append(label)};
    form.append(node('small',zone+' · '+cwd+' · '+(model||'Выбери модель в чате')));
    field('Задача',text);field('Первый запуск',date);field('Повтор',repeat);
    form.append(node('small','Каждый запуск создаёт новый чат и расходует квоту. Только чтение, без подтверждений. Пропущенный разовый запуск выполнится после включения сервера.'),submit);
    form.onsubmit=async e=>{
      e.preventDefault();submit.disabled=true;
      try{await run({action:'add',prompt:text.value,at:new Date(date.value).getTime(),zone,cwd,model,daily:repeat.value==='daily'})}
      catch(err){toast(err.message)}finally{submit.disabled=false}
    };
    box.append(form);
    if(!jobs.length)box.append(node('small','Запланированных задач пока нет'));
    for(const job of jobs){
      const ended=!job.daily&&job.last;
      const date=new Date(job.at).toLocaleString('ru-RU',{timeZone:job.zone,dateStyle:job.daily?undefined:'short',timeStyle:'short'});
      const desc=[job.daily?'Ежедневно':'Один раз',date,job.zone,job.model,job.cwd,!ended&&!job.enabled?'Пауза':'',job.status,job.last?new Date(job.last).toLocaleString('ru-RU'):''].filter(Boolean).join(' · ');
      const actions=[];
      if(job.threadId)actions.push(button('Чат',()=>{closeSettings();return openThread(job.threadId)}));
      if(!ended)actions.push(button(job.enabled?'Пауза':'Включить',()=>run({action:'toggle',id:job.id})));
      actions.push(button('Удалить',()=>{if(confirm('Удалить задачу из расписания? Созданные чаты останутся.'))return run({action:'remove',id:job.id})},'lx-danger'));
      row(box,job.prompt,desc,...actions);
    }
  }
  async function panel(page,root){
    const box=node('div',null,'lx-panel');
    root.replaceChildren(box);
    const reload=()=>panel(page,root);
    const loading=node('small','Загрузка…');box.append(loading);
    try {
      if(page==='schedule'){
        const jobs=await rpc('host/schedules',{action:'list'});
        schedules(box,jobs,reload);
      }else if(page==='connections'){
        const status={notStarted:'Не запущен',starting:'Запускается',connected:'Подключён',authenticationRequired:'Нужен вход',failed:'Ошибка',cancelled:'Остановлен',disabled:'Отключён'};
        const configured=new Map((await rpc('host/mcp',{})).map(s=>[s.name,s]));
        const manage=(s,entry)=>{
          if(!s||s.name==='codex_apps'||!/^[-a-zA-Z0-9_]{1,64}$/.test(s.name))return;
          entry.append(button(s.enabled?'Отключить':'Включить',async()=>{
            await rpc('host/mcp',{action:'toggle',name:s.name,enabled:!s.enabled});await reload();
          }),button('Удалить',async()=>{
            if(!confirm('Удалить конфигурацию '+s.name+' из config.toml?'))return;
            await rpc('host/mcp',{action:'remove',name:s.name});await reload();
          },'danger'));
        };
        const form=node('form',null,'lx-mcp'),name=node('input'),url=node('input');
        name.placeholder='Имя сервера';name.required=true;name.maxLength=64;
        url.placeholder='https://example.org/mcp';url.type='url';url.required=true;
        const add=node('button','Добавить MCP','lx-btn');
        form.append(name,url,add);
        form.onsubmit=async e=>{
          e.preventDefault();add.disabled=true;
          try{await rpc('host/mcp',{action:'add',name:name.value.trim(),url:url.value.trim()});await reload()}
          catch(error){toast(error.message)}finally{add.disabled=false}
        };
        box.append(form,node('small','HTTP(S) без секретов в адресе. Подключай только доверенные серверы. Изменения общие для всех чатов.'));
        box.append(button('Перезагрузить конфигурацию MCP',async()=>{await rpc('config/mcpServer/reload',{});await reload()}));
        let cursor=null, count=0;
        do {
          const result=await rpc('mcpServerStatus/list',{cursor,limit:100});
          for(const server of result.data){
            count++;
            const tools=Object.keys(server.tools||{});
            const entry=row(box,server.name,[server.name==='codex_apps'?'Встроенный · '+(status[server.runtimeStatus]||'нет данных о соединении'):status[server.runtimeStatus]||'Нет данных о соединении','Инструментов — '+tools.length,server.toolsError].filter(Boolean).join(' · '));
            manage(configured.get(server.name),entry);configured.delete(server.name);
            if(tools.length){
              const d=node('details');d.append(node('summary','Инструменты'),node('small',tools.sort().join(' · ')));entry.append(d);
            }
          }
          cursor=result.nextCursor;
        }while(cursor);
        for(const s of configured.values())manage(s,row(box,s.name,s.enabled?'Ожидает подключения':'Отключён'));
        if(!count&&!configured.size)box.append(node('small','Серверы MCP не настроены'));
      }else if(page==='skills-settings'){
        const cwd=currentComposerCwd()||state.config.defaultCwd;
        box.append(node('small',cwd));
        const result=await rpc('skills/list',{cwds:[cwd],forceReload:true});
        for(const group of result.data){
          for(const err of group.errors||[])box.append(node('small',err.message||'Ошибка загрузки навыка'));
          if(!group.skills.length)box.append(node('small','Навыки не найдены'));
          for(const skill of group.skills){
            const name=skill.interface?.displayName||skill.name;
            const toggle=button(skill.enabled?'Отключить':'Включить',async()=>{
              await rpc('skills/config/write',{path:skill.path,enabled:!skill.enabled});
              await reload();
            });
            const el=row(box,name,skill.shortDescription||skill.description,toggle);
            el.title=skill.path;
          }
        }
      }else{
        let cursor=null,count=0;
        do{
          const result=await rpc('thread/list',{archived:true,limit:50,cursor});
          for(const th of result.data){
            count++;
            row(box,titleOf(th),th.cwd,button('Восстановить',async()=>{
              await rpc('thread/unarchive',{threadId:th.id});
              await refreshThreadList();await reload();
            }));
          }
          cursor=result.nextCursor;
        }while(cursor);
        if(!count)box.append(node('small','Архив пуст'));
      }
      box.append(button('Обновить',reload));
    } catch(e){box.append(node('small',e.message||'Не удалось загрузить данные'),button('Повторить',reload))}
    finally{loading.remove()}
  }
  return {chat,panel};
}
