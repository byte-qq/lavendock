import WebSocket from 'ws';

const base=process.env.CODEX_WEBUI_TEST_URL||'http://127.0.0.1:8899';
const response=await fetch(`${base}/api/account`,{cache:'no-store'});
const account=await response.json();
const keys=Object.keys(account).sort();
const expected=['avatarUrl','displayName','initials','planType','type'];
const result={status:response.status,keys,hasDisplayName:Boolean(account.displayName),avatarUrl:account.avatarUrl||null};
if(response.ok&&account.avatarUrl){
  const avatar=await fetch(`${base}${account.avatarUrl}`,{cache:'no-store',redirect:'error'});
  result.avatar={status:avatar.status,contentType:avatar.headers.get('content-type'),length:(await avatar.arrayBuffer()).byteLength};
}
const foreignHostResponse=await fetch(`${base}/api/account`,{headers:{host:'codex.example.com'},cache:'no-store'});
result.foreignHostStatus=foreignHostResponse.status;
const proxyHeaders={'x-forwarded-for':'192.0.2.10','sec-fetch-site':'same-origin'};
const profilePaths=['/api/account','/api/account/avatar'];
const noSession=await Promise.all(profilePaths.map(path=>fetch(base+path,{headers:proxyHeaders})));
result.proxyWithoutSession=noSession.map(response=>response.status);
if(result.proxyWithoutSession.some(status=>status!==401))throw new Error('Proxy requests must require authentication');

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
  const [profile,avatar]=await Promise.all(profilePaths.map(path=>fetch(base+path,{headers})));
  if(!profile.ok)throw new Error('Authenticated proxy request could not read profile');
  const identity=await profile.json();
  if(Object.keys(identity).sort().join()!==expected.join())throw new Error('Unexpected public profile fields');
  if(identity.avatarUrl){
    if(!avatar.ok||!avatar.headers.get('content-type')?.startsWith('image/')||
       !avatar.headers.get('cache-control')?.includes('no-store')||!(await avatar.arrayBuffer()).byteLength){
      throw new Error('Authenticated proxy request could not read a private avatar');
    }
  }else if(avatar.status!==404)throw new Error('Missing avatar must return 404');
  const otherSite=await Promise.all(profilePaths.map(path=>fetch(base+path,{headers:{...headers,'sec-fetch-site':'same-site'}})));
  if(otherSite.some(response=>response.status!==403))throw new Error('Profile routes must reject same-site cross-origin requests');
  result.proxyWithSession={profile:profile.status,avatar:avatar.status};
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
if(response.status!==200||JSON.stringify(keys)!==JSON.stringify(expected)||!account.displayName||'email' in account||'imageUrl' in account||JSON.stringify(account).toLowerCase().includes('token')||(account.avatarUrl&&(!result.avatar?.status||!result.avatar.contentType?.startsWith('image/')||!result.avatar.length))||result.foreignHostStatus!==401||blockedRpc.type!=='rpc/error')process.exit(1);
