import {existsSync, readFileSync, writeFileSync, renameSync, unlinkSync} from 'node:fs';
import {join} from 'node:path';
import {randomUUID} from 'node:crypto';

export function createPreferences({home,broadcast}){
  const file=join(home,'lezi-preferences.json');
  const read=()=>existsSync(file)?JSON.parse(readFileSync(file,'utf8')):{revision:0,entries:[]};
  function write(snapshot){
    const temporary=file+'.'+randomUUID();
    try{
      writeFileSync(temporary,JSON.stringify(snapshot),{mode:0o600,flag:'wx',flush:true});
      renameSync(temporary,file);
    }catch(error){
      try{unlinkSync(temporary)}catch{}
      throw error;
    }
  }
  function validId(id){return typeof id==='string'&&id.length>0&&id.length<=200&&!/[\s\u0000-\u001f]/.test(id)}
  function validModel(value){
    return value&&typeof value.model==='string'&&value.model.length>0&&value.model.length<=200&&typeof value.reasoningEffort==='string'&&value.reasoningEffort.length<=64;
  }
  function manage({action='read',threadId,pinned,model,entries}){
    const snapshot=read();
    if(action==='read')return snapshot;
    const data=new Map(snapshot.entries);
    let skippedPins=0;
    function update(id,patch){data.set(id,{...data.get(id),...patch})}
    if(action==='import'){
      if(!Array.isArray(entries)||entries.length>100)throw Error('Некорректный импорт настроек');
      let pinnedCount=snapshot.entries.filter(([,item])=>item.pinned===true).length;
      for(const entry of entries){
        if(!Array.isArray(entry)||!validId(entry[0])||!entry[1])continue;
        const [id,value]=entry,previous=data.get(id)||{},patch={};
        if(value.pinned===true&&previous.pinned===undefined){
          if(pinnedCount<100){patch.pinned=true;pinnedCount++}
          else skippedPins++;
        }
        if(validModel(value.model)&&previous.model===undefined)patch.model={model:value.model.model,reasoningEffort:value.model.reasoningEffort};
        if(Object.keys(patch).length)update(id,patch);
      }
    }else{
      if(!validId(threadId))throw Error('Выбери чат');
      if(action==='pin'&&typeof pinned==='boolean')update(threadId,{pinned});
      else if(action==='model'&&validModel(model))update(threadId,{model:{model:model.model,reasoningEffort:model.reasoningEffort}});
      else if(action==='forget')update(threadId,{pinned:false,model:null});
      else throw Error('Некорректные настройки чата');
    }
    const next={revision:snapshot.revision+1,entries:[...data]};
    if(next.entries.filter(([,item])=>item.pinned===true).length>100)throw Error('Можно закрепить до 100 чатов');
    write(next);
    broadcast({type:'codex/notification',payload:{method:'desktop/preferences',params:next}});
    return {...next,skippedPins};
  }
  return manage;
}
