import {localDownloadUrl} from './rendering.js';

// Read the already rendered citations in timeline order, including prepended history.
export function artifacts({panel,list,conversation,previewPath,t,showSource}){
  const sources=new WeakMap();
  let pending,timer,signature;
  function reset(){
    pending?.abort();
    clearTimeout(timer);
    list.replaceChildren();
    signature=null;
  }
  function track(node,item,cwd){
    if(!node||!['agentMessage','imageGeneration','fileChange'].includes(item.type))return;
    const paths=[];
    if(item.type==='imageGeneration'&&item.savedPath)paths.push({path:item.savedPath});
    if(item.type==='fileChange'&&item.status==='completed'){
      for(const change of item.changes||[]){
        const path=change.path||change.filePath;
        const moved=change.kind?.move_path||change.kind?.movePath;
        if(path)paths.push({path,deleted:!!moved||(change.kind?.type||change.kind)==='delete'});
        if(moved)paths.push({path:moved});
      }
    }
    if(node.dataset.artifactSource!==String(item.id))node.dataset.artifactSource=item.id;
    sources.set(node,{cwd,paths,message:item.type==='agentMessage'});
    if(!panel.hidden){
      clearTimeout(timer);
      timer=setTimeout(render,120);
    }
  }
  function collect(){
    const results=new Map();
    for(const node of conversation.querySelectorAll('[data-artifact-source]')){
      const source=sources.get(node);
      if(!source)continue;
      const {cwd,paths,message}=source;
      const entries=message?[...node.querySelectorAll('[data-file-download],[data-file-reference],[data-image-path]')].map(link=>{
        let path=link.dataset.fileDownload||link.dataset.fileReference||link.dataset.imagePath;
        try{path=decodeURIComponent(path)}catch{}
        return {path};
      }):paths;
      for(const {path,deleted} of entries){
        if(!path||path.startsWith('//'))continue;
        const absolute=path.startsWith('/')||path.startsWith('~/')?path:cwd+'/'+path;
        const key=new URL('http://local/'+encodeURIComponent(absolute).replaceAll('%2F','/')).pathname;
        results.delete(key);
        if(!deleted)results.set(key,{path,cwd,node});
      }
    }
    return [...results.values()].reverse();
  }
  function render(force=false){
    if(panel.hidden)return;
    const entries=collect();
    const next=JSON.stringify(entries.map(({path,cwd,node})=>[path,cwd,node.dataset.artifactSource]));
    if(!force&&signature===next)return;
    reset();
    signature=next;
    if(!entries.length){list.textContent=t('No artifacts yet');return}
    pending=new AbortController();
    const {signal}=pending;
    const queue=[];
    for(const {path,cwd,node} of entries){
      const row=document.createElement('div'),open=document.createElement('button'),source=document.createElement('button');
      row.className='artifact-row';
      open.textContent=path;
      open.title=path;
      open.disabled=true;
      open.onclick=()=>previewPath(cwd,path);
      source.textContent=t('Show message');
      source.onclick=()=>showSource(node);
      row.append(open,source);
      list.append(row);
      queue.push(async()=>{
        try{
          const response=await fetch(localDownloadUrl(encodeURIComponent(path),cwd),{method:'HEAD',signal,cache:'no-store'});
          if(!response.ok)throw Error();
          open.disabled=false;
        }catch{if(!signal.aborted)open.textContent=path+' · '+t('File unavailable')}
      });
    }
    async function check(){while(!signal.aborted&&queue.length)await queue.shift()()}
    for(let i=0;i<4;i++)void check();
  }
  return {track,render,reset};
}
