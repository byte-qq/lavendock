import WebSocket from 'ws';

const base=process.env.CODEX_WEBUI_TEST_URL||'http://127.0.0.1:8899';
const response=await fetch(`${base}/api/account`,{cache:'no-store'});
const account=await response.json();
const keys=Object.keys(account).sort();
const expected=['planType','type'];
const result={status:response.status,keys};
const foreignHostResponse=await fetch(`${base}/api/account`,{headers:{host:'codex.example.com'},cache:'no-store'});
result.foreignHostStatus=foreignHostResponse.status;
const proxyHeaders={'x-forwarded-for':'192.0.2.10','sec-fetch-site':'same-origin'};
const profilePath='/api/account';
const noSession=await fetch(base+profilePath,{headers:proxyHeaders});
result.proxyWithoutSession=noSession.status;
if(noSession.status!==401)throw new Error('Proxy requests must require authentication');

const password=process.env.CODEX_WEBUI_TEST_PASSWORD;
if(password){
  const login=await fetch(base+'/api/auth/login',{
    method:'POST',
    headers:{...proxyHeaders,'content-type':'application/json'},
    body:JSON.stringify({password}),
  });
  const cookie=login.headers.get('set-cookie')?.split(';',1)[0];
  if(!login.ok||!cookie)throw new Error('Could not start a test browser session');
  const headers={...proxyHeaders,cookie};
  const profile=await fetch(base+profilePath,{headers});
  if(!profile.ok)throw new Error('Authenticated proxy request could not read account status');
  const identity=await profile.json();
  if(Object.keys(identity).sort().join()!==expected.join())throw new Error('Unexpected public account fields');
  const otherSite=await fetch(base+profilePath,{headers:{...headers,'sec-fetch-site':'same-site'}});
  if(otherSite.status!==403)throw new Error('Account status must reject same-site cross-origin requests');
  result.proxyWithSession=profile.status;
}
const blockedRpc=await new Promise((resolve,reject)=>{
  const url=new URL('/ws',base);
  url.protocol=url.protocol==='https:'?'wss:':'ws:';
  const ws=new WebSocket(url);
  const timer=setTimeout(()=>{ws.close();reject(new Error('account RPC check timed out'))},10_000);
  ws.on('open',()=>ws.send(JSON.stringify({type:'rpc',id:991,method:'account/read',params:{}})));
  ws.on('message',raw=>{const message=JSON.parse(String(raw));if(message.id!==991)return;clearTimeout(timer);ws.close();resolve(message)});
  ws.on('error',reject);
});
result.blockedRpc=blockedRpc;
console.log(JSON.stringify(result,null,2));
if(response.status!==200||JSON.stringify(keys)!==JSON.stringify(expected)||foreignHostResponse.status!==401||blockedRpc.type!=='rpc/error')process.exit(1);
