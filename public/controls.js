import {effortLabel, fillTaskEfforts} from './task-effort.js';

const scheduleAccessLabels = {
  'read-only': 'Read-only', 'workspace-write': 'Workspace write', 'danger-full-access': 'Full access',
};

export function controls({desk,rpc, openSettings, refreshThreadList, state, titleOf, startNewTask, renderThreads, renderHeader, deleteThread, currentComposerCwd, toast, openThread, closeSettings, i18n}) {
  const t=(message,values)=>i18n.t(message,values);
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
      try{await fn()}catch(e){toast(e.message||'Request failed')}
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
    action(desk.pins.has(thread.id)?'Unpin':'Pin',()=>desk.toggle(thread.id));
    action('Fork chat',async()=>{
      if(thread.status?.type==='active')throw Error('Wait for the task to finish');
      const {thread:fork}=await rpc('thread/fork',{threadId:thread.id,excludeTurns:true});
      await refreshThreadList();
      await openThread(fork.id,fork);
      toast('Chat fork created');
    });
    action('Compact context',async()=>{
      if(thread.status?.type==='active')throw Error('Wait for the task to finish');
      if(thread.status?.type==='notLoaded')await rpc('thread/resume',{threadId:thread.id,excludeTurns:true});
      await rpc('thread/compact/start',{threadId:thread.id});
      toast('Context compaction started');
    });
    action('Rename',async()=>{
      const name=prompt(t('Chat name'),titleOf(thread))?.trim();
      if(!name || name===titleOf(thread))return;
      await rpc('thread/name/set',{threadId:thread.id,name});
      thread.name=name;
      if(state.active?.id===thread.id)state.active.name=name;
      renderThreads();renderHeader();await refreshThreadList();
    });
    action('Archive',async()=>{
      if(thread.status?.type==='active')throw Error('Wait for the task to finish');
      await rpc('thread/archive',{threadId:thread.id});if(desk.pins.has(thread.id))try{await desk.toggle(thread.id)}catch(error){toast(error.message)}if(document.querySelector('#threadSearch').value)desk.search();
      if(state.active?.id===thread.id)startNewTask();
      await refreshThreadList();toast('Chat archived');
    });
    action('Open archive',()=>openSettings('data-controls'));
    action('Delete',()=>deleteThread(thread),'lx-danger');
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
    const form=node('form',null,'schedule-form');
    const text=node('textarea'); text.placeholder='What should Codex work on?';text.required=true;text.maxLength=12000;
    const date=node('input');date.type='datetime-local';date.required=true;
    const next=new Date(Date.now()+3600000);
    date.value=new Date(next.getTime()-next.getTimezoneOffset()*60000).toISOString().slice(0,16);
    const repeat=node('select');
    repeat.append(new Option('Once','once'),new Option('Daily','daily'));
    const effort=node('select');
    fillTaskEfforts(effort,state.models.find(entry=>entry.model===model));
    const access=node('select');
    for (const [mode,label] of Object.entries(scheduleAccessLabels)) {
      if (mode!=='danger-full-access' || state.permissionVisibility.fullAccess) access.add(new Option(label,mode));
    }
    const submit=node('button','Schedule task','lx-btn lx-primary');
    const field=(title,input)=>{
      const label=node('label',null,'schedule-field');
      label.append(node('span',title),input);
      form.append(label);
    };
    form.append(node('small',zone+' · '+cwd+' · '+(model||'Choose a model in the chat'),'schedule-context'));
    field('Task',text);field('First run',date);field('Repeat',repeat);
    field('Reasoning effort',effort);field('Permissions',access);
    const footer=node('div',null,'schedule-actions');
    footer.append(node('small','Each run starts a new chat, uses your quota, and runs without approval prompts. If a one-time task is missed, it runs when the server comes back online.'),submit);
    form.append(footer);
    form.onsubmit=async e=>{
      e.preventDefault();
      if (access.value==='danger-full-access' && !confirm(t('Schedule this task with unrestricted access to files and the internet?'))) return;
      submit.disabled=true;
      try{await run({action:'add',prompt:text.value,at:new Date(date.value).getTime(),zone,cwd,model,
        daily:repeat.value==='daily',effort:effort.value,access:access.value})}
      catch(err){toast(err.message)}finally{submit.disabled=false}
    };
    box.append(form);
    if(!jobs.length)box.append(node('small','No scheduled tasks yet'));
    for(const job of jobs){
      const ended=!job.daily&&job.last;
      const date=new Date(job.at).toLocaleString(i18n.locale,{timeZone:job.zone,dateStyle:job.daily?undefined:'short',timeStyle:'short'});
      const desc=[t(job.daily?'Daily':'Once'),date,job.zone,job.model,t(effortLabel(job.effort)),
        t(scheduleAccessLabels[job.access ?? 'read-only']),job.cwd,!ended&&!job.enabled?t('Paused'):'',
        job.status,job.last?new Date(job.last).toLocaleString(i18n.locale):''].filter(Boolean).join(' · ');
      const actions=[];
      if(job.threadId)actions.push(button('Chat',()=>{closeSettings();return openThread(job.threadId)}));
      if(!ended)actions.push(button(job.enabled?'Pause':'Enable',()=>run({action:'toggle',id:job.id})));
      actions.push(button('Delete',()=>{if(confirm(t('Remove the scheduled task? Its existing chats will stay.')))return run({action:'remove',id:job.id})},'lx-danger'));
      row(box,job.prompt,desc,...actions);
    }
  }
  async function panel(page,root){
    const box=node('div',null,'lx-panel');
    root.replaceChildren(box);
    const reload=()=>panel(page,root);
    const loading=node('small','Loading…');box.append(loading);
    try {
      if(page==='schedule'){
        const jobs=await rpc('host/schedules',{action:'list'});
        schedules(box,jobs,reload);
      }else if(page==='connections'){
        const status={notStarted:'Not started',starting:'Starting',connected:'Connected',authenticationRequired:'Sign-in required',failed:'Error',cancelled:'Stopped',disabled:'Disabled'};
        const configured=new Map((await rpc('host/mcp',{})).map(s=>[s.name,s]));
        const manage=(s,entry)=>{
          if(!s||s.name==='codex_apps'||!/^[-a-zA-Z0-9_]{1,64}$/.test(s.name))return;
          entry.append(button(s.enabled?'Disable':'Enable',async()=>{
            await rpc('host/mcp',{action:'toggle',name:s.name,enabled:!s.enabled});await reload();
          }),button('Delete',async()=>{
            if(!confirm(t('Remove the configuration for {name} from config.toml?',{name:s.name})))return;
            await rpc('host/mcp',{action:'remove',name:s.name});await reload();
          },'danger'));
        };
        const form=node('form',null,'lx-mcp'),name=node('input'),url=node('input');
        name.placeholder='Server name';name.required=true;name.maxLength=64;
        url.placeholder='https://example.org/mcp';url.type='url';url.required=true;
        const add=node('button','Add MCP server','lx-btn');
        form.append(name,url,add);
        form.onsubmit=async e=>{
          e.preventDefault();add.disabled=true;
          try{await rpc('host/mcp',{action:'add',name:name.value.trim(),url:url.value.trim()});await reload()}
          catch(error){toast(error.message)}finally{add.disabled=false}
        };
        box.append(form,node('small','Use HTTP(S) without secrets in the URL. Connect only to trusted servers. Changes apply to all chats.'));
        box.append(button('Reload MCP configuration',async()=>{await rpc('config/mcpServer/reload',{});await reload()}));
        let cursor=null, count=0;
        do {
          const result=await rpc('mcpServerStatus/list',{cursor,limit:100});
          for(const server of result.data){
            count++;
            const tools=Object.keys(server.tools||{});
            const entry=row(box,server.name,[server.name==='codex_apps'?t('Built in'):'',t(status[server.runtimeStatus]||'No connection information'),t('Tools: {count}',{count:tools.length}),server.toolsError].filter(Boolean).join(' · '));
            manage(configured.get(server.name),entry);configured.delete(server.name);
            if(tools.length){
              const d=node('details');d.append(node('summary','Tools'),node('small',tools.sort().join(' · ')));entry.append(d);
            }
          }
          cursor=result.nextCursor;
        }while(cursor);
        for(const s of configured.values())manage(s,row(box,s.name,t(s.enabled?'Waiting to connect':'Disabled')));
        if(!count&&!configured.size)box.append(node('small','No MCP servers configured'));
      }else if(page==='skills-settings'){
        const cwd=currentComposerCwd()||state.config.defaultCwd;
        box.append(node('small',cwd));
        const result=await rpc('skills/list',{cwds:[cwd],forceReload:true});
        for(const group of result.data){
          for(const err of group.errors||[])box.append(node('small',err.message||'Could not load skill'));
          if(!group.skills.length)box.append(node('small','No skills found'));
          for(const skill of group.skills){
            const name=skill.interface?.displayName||skill.name;
            const toggle=button(skill.enabled?'Disable':'Enable',async()=>{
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
            row(box,titleOf(th),th.cwd,button('Restore',async()=>{
              await rpc('thread/unarchive',{threadId:th.id});
              await refreshThreadList();await reload();
            }));
          }
          cursor=result.nextCursor;
        }while(cursor);
        if(!count)box.append(node('small','Archive is empty'));
      }
      box.append(button('Refresh',reload));
    } catch(e){box.append(node('small',e.message||'Could not load data'),button('Retry',reload))}
    finally{loading.remove()}
  }
  return {chat,panel};
}
