import {existsSync, readFileSync, writeFileSync, renameSync, realpathSync, statSync} from 'node:fs';
import {join, relative, isAbsolute} from 'node:path';
import {randomUUID} from 'node:crypto';

const schedulePermissions = new Map([
  ['read-only', () => ({type:'readOnly',networkAccess:false})],
  ['workspace-write', cwd => ({type:'workspaceWrite',writableRoots:[cwd],networkAccess:false,
    excludeTmpdirEnvVar:true,excludeSlashTmp:true})],
  ['danger-full-access', () => ({type:'dangerFullAccess'})],
]);

export function scheduler({home, root, request, ready}) {
  const file = join(home, 'lezi-schedules.json');
  const read = () => existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : [];
  function save(jobs) {
    const tmp = file + '.' + randomUUID();
    writeFileSync(tmp, JSON.stringify(jobs), {mode:0o600, flag:'wx'});
    renameSync(tmp, file);
  }
  function folder(path) {
    const cwd = realpathSync(path);
    const rel = relative(realpathSync(root), cwd);
    if (rel.startsWith('..') || isAbsolute(rel) || !statSync(cwd).isDirectory())
      throw Error('Выбери папку внутри рабочей области');
    return cwd;
  }
  function update(id, patch) {
    const jobs=read(), job=jobs.find(j=>j.id===id);
    if (job) { Object.assign(job,patch); save(jobs); }
  }
  function manage(p) {
    const jobs=read();
    if (p.action==='list') return jobs;
    if (p.action==='add') {
      const {at,daily,zone,model,prompt,effort='',access='read-only'}=p;
      if(jobs.length>=100 || typeof prompt!=='string' || !prompt.trim() || prompt.length>12000 ||
         typeof model!=='string' || !model || model.length>200 || typeof zone!=='string' ||
         typeof daily!=='boolean' || !Number.isSafeInteger(at) || at<=Date.now() || at>8640000000000000)
        throw Error('Проверь время, модель и текст задачи');
      new Intl.DateTimeFormat('en',{timeZone:zone});
      if (typeof effort !== 'string' || (effort && !/^[a-z][a-z0-9_-]{0,31}$/.test(effort)))
        throw Error('Некорректная глубина рассуждений');
      if (!schedulePermissions.has(access)) throw Error('Некорректный режим доступа');
      jobs.push({id:randomUUID(),at,daily,zone,model,effort,access,prompt:prompt.trim(),cwd:folder(p.cwd),enabled:true});
    } else {
      const i=jobs.findIndex(j=>j.id===p.id);
      if(i<0) throw Error('Задача не найдена');
      if(p.action==='remove') jobs.splice(i,1);
      else if(p.action==='toggle') {
        if(!jobs[i].daily && jobs[i].at<=Date.now()) throw Error('Время уже прошло');
        jobs[i].enabled=!jobs[i].enabled;
      } else throw Error('Неизвестная операция');
    }
    save(jobs);
    return jobs;
  }
  function due(job,now) {
    if(!job.enabled || now<job.at) return false;
    if(!job.daily) return true;
    const fmt=new Intl.DateTimeFormat('sv-SE',{timeZone:job.zone, year:'numeric', month:'2-digit',
      day:'2-digit', hour:'2-digit',minute:'2-digit',hourCycle:'h23'});
    const stamp=fmt.format(now);
    return stamp.slice(-5)===fmt.format(job.at).slice(-5) &&
      (!job.last || fmt.format(job.last).slice(0,10)!==stamp.slice(0,10));
  }
  let busy=false;
  async function tick(now=Date.now()) {
    if(busy || !ready()) return;
    busy=true;
    try {
      for(const {id} of read()) {
        const job=read().find(j=>j.id===id);
        if(!job || !due(job,now)) continue;
        // Claim before sending so a restart cannot repeat a billed turn.
        update(id,{last:now,enabled:job.daily,status:'Запуск',threadId:null});
        try {
          const cwd=folder(job.cwd);
          const access=job.access ?? 'read-only';
          const sandboxPolicy=schedulePermissions.get(access)(cwd);
          const {thread}=await request('thread/start',{cwd,model:job.model,
            sandbox:access,approvalPolicy:'never'});
          update(id,{threadId:thread.id,status:'В работе'});
          await request('turn/start',{threadId:thread.id,input:[{type:'text',text:job.prompt,text_elements:[]}],
            effort:job.effort || undefined,approvalPolicy:'never',sandboxPolicy});
        } catch {update(id,{status:'Ошибка запуска'});}
      }
    } finally {busy=false;}
  }
  function completed({threadId,turn}) {
    const job=read().find(j=>j.threadId===threadId && j.status==='В работе');
    if(job) update(job.id,{status:turn?.status==='completed'?'Готово':'Прервано или ошибка'});
  }
  return {manage,tick,completed};
}
