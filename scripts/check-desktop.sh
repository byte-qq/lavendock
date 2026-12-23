#!/bin/sh
# Run only inside a disposable Docker container, without real user data.
set -eu
cd /app
check=$(mktemp -d)
export HOME="$check" CODEX_HOME="$check/.codex"
mkdir "$CODEX_HOME"
codex --version
codex app-server generate-ts --out "$check/schema"
node --input-type=module - "$check/schema/ClientRequest.ts" <<'JS'
import {readFileSync} from 'node:fs';
const client=readFileSync(process.argv[2],'utf8');
const allow=readFileSync('server-security.js','utf8').split('const BROWSER_RPC_METHODS = new Set([')[1].split(']);')[0];
const methods=[...allow.matchAll(/"([^"]+)"/g)].map(m=>m[1]).filter(x=>!x.startsWith('host/'));
methods.push('account/read','config/value/write');
if(methods.length<15)throw Error('Empty RPC manifest');
const missing=methods.filter(m=>!client.includes('"'+m+'"'));
if(missing.length)throw Error('Missing CLI methods: '+missing.join(', '));
console.log('CLI methods:',methods.length);
JS
bun run test:unit
node --test desktop.test.mjs schedules.test.mjs
node --input-type=module <<'JS'
import {spawn} from 'node:child_process';
const child=spawn(process.env.CODEX_WEBUI_NODE,['terminal-worker.js','/workspace/work','90','24'],{stdio:['pipe','pipe','inherit','ipc']});
let output='';
const timer=setTimeout(()=>child.kill('SIGKILL'),6000);
child.stdout.on('data',data=>{output+=data});
child.on('close',code=>{
  clearTimeout(timer);
  if(code!==0||!output.includes('pty-376'))throw Error('PTY failed: '+code);
  console.log('PTY OK');
});
child.stdin.write('echo pty-$((320+56)); exit\r');
JS
