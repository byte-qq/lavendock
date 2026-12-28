import {test, expect} from "bun:test";
import {EventEmitter} from "node:events";
import {PassThrough} from "node:stream";
import {createExecutor, retryDelay, connectionOutcome} from "../dot-executor";
import {dotIdentity} from "../dots-service";

const auth = {authMethod:"chatgpt",authToken:"a."+Buffer.from(JSON.stringify({
  "https://api.openai.com/auth":{chatgpt_account_id:"account",chatgpt_user_id:"viewer"}
})).toString("base64url")+".b"};
const owner = dotIdentity(auth).owner;
const tick = () => Bun.sleep(10);
function fixture(status=200, account=owner) {
  const procs:any[] = [], delays:number[] = [], requests:any[] = [];
  let time=0;
  const service = createExecutor(async()=>auth,{
    installation:"test",owner:account,now:()=>time,delay:n=>{delays.push(n);return 1},
    http:(async (url:string,opts:any)=>{
      requests.push({url,opts});
      return Response.json({executor_id:"target"},{status});
    }) as any,
    run:id=>{
      const proc:any = Object.assign(new EventEmitter(),{id,stdout:new PassThrough(),stderr:new PassThrough(),
        stdin:new PassThrough(),kill(){this.killed=true;this.emit("exit");}});
      procs.push(proc);
      return proc;
    }
  });
  return {service,procs,delays,requests,advance:()=>time+=60000};
}
test("Desktop process retry jitter and cap",()=>{
  expect([0,1,2,7].map(n=>retryDelay(n,0))).toEqual([1000,1000,2000,30000]);
  expect(retryDelay(10,1)).toBe(60000);
});
test("one executor, socket recovery, crash, stable reset, stop",async()=>{
  const {service,procs,requests,delays,advance}=fixture();
  service.start();service.start();await tick();
  const {url,opts}=requests[0];
  expect(url.endsWith("/flora/cca/executor")).toBe(true);
  expect(opts.redirect).toBe("error");
  expect(JSON.parse(opts.body).installation_id).toBe("test");
  const event=(outcome:string)=>procs.at(-1).stderr.write(JSON.stringify({
    fields:{noise_event:"rendezvous_connection",noise_outcome:outcome}})+"\n");
  event("ok");event("disconnected");event("ok");await tick();
  expect(procs.length).toBe(1);
  expect(procs[0].id).toBe("target");
  procs[0].emit("exit");await tick();
  procs[1].emit("error",Error());procs[1].emit("exit");await tick();
  event("ok");advance();procs[2].emit("exit");await tick();
  expect(delays).toEqual([0,1,0]);
  service.stop();await tick();
  expect(procs.length).toBe(4);
  expect(procs[3].killed).toBe(true);
  expect(procs[3].stdin.writableEnded).toBe(true);
});
test("account mismatch, denied registration and cancelled startup",async()=>{
  for (const [status,identity,count] of [[200,"other",0],[403,owner,1],[200,owner,0]] as const) {
    const {service,requests,procs,delays}=fixture(status,identity);
    service.start();
    if (identity===owner && status===200) service.stop();
    await tick();service.stop();
    expect(requests.length).toBe(count);
    expect(procs.length+delays.length).toBe(0);
  }
});
test("stop cancels transient registration retry",async()=>{
  const {service,requests,delays}=fixture(503);
  service.start();await tick();service.stop();
  const count=requests.length;await tick();
  expect(delays.length).toBeGreaterThan(0);
  expect(requests.length).toBe(count);
});

test("ANSI rendezvous event from the Linux CLI",()=>{
  expect(connectionOutcome('codex_exec_server::remote: noise_event\x1b[0m="rendezvous_connection" noise_outcome="ok"')).toBe("ok");
  expect(connectionOutcome('noise_event="registration" noise_outcome="ok"')).toBeUndefined();
});
