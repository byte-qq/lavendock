import assert from 'node:assert/strict';
import {mkdtemp, rm} from 'node:fs/promises';
import {createServer} from 'node:http';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {WebSocketServer} from 'ws';
import {chromium} from 'playwright';
import {launchOptions, root} from './browser-runtime.mjs';

const profile = await mkdtemp(join(tmpdir(), 'lezi-preview-test-'));
const password = 'preview-test-password';
const upstreamRequests = [];
let browser, server;

function listen(server) {
  return new Promise((resolve, reject) => {
    server.once('error', reject).listen(0, '127.0.0.1', () => resolve(server.address().port));
  });
}

async function unusedPort() {
  const probe = createServer();
  const port = await listen(probe);
  await new Promise((resolve, reject) => probe.close(error => error ? reject(error) : resolve()));
  return port;
}

const devApp = createServer(async (req, res) => {
  upstreamRequests.push({path: req.url, ...req.headers});
  switch (req.url) {
    case '/':
      res.writeHead(200, {'content-type': 'text/html'});
      return res.end('<!doctype html><h1>Linux test app</h1><a href="/redirect">Deep link</a><a href="/account">Account</a><p id="result"></p><script type="module" src="/main.js"></script>');
    case '/login': {
      if (req.method === 'POST') {
        const chunks = [];
        for await (const chunk of req) chunks.push(chunk);
        const form = new URLSearchParams(Buffer.concat(chunks).toString('utf8'));
        if (form.get('username') !== 'demo' || form.get('password') !== 'fixture-password') {
          res.writeHead(403);
          return res.end('Incorrect demo login');
        }
        res.writeHead(303, {
          location: '/account',
          'set-cookie': ['upstream-test=logged-in; Path=/account; HttpOnly; SameSite=Lax',
            'another-test=present; Path=/account; HttpOnly'],
        });
        return res.end();
      }
      res.writeHead(200, {'content-type': 'text/html'});
      return res.end('<h1>Application sign in</h1><form action="/login" method="post"><label>User <input name="username"></label><label>Password <input name="password" type="password"></label><button>Sign in</button></form>');
    }
    case '/account':
      if (!req.headers.cookie?.includes('upstream-test=logged-in') || !req.headers.cookie.includes('another-test=present')) {
        res.writeHead(302, {location: '/login'});
        return res.end();
      }
      res.writeHead(200, {'content-type': 'text/html'});
      return res.end('<h1>Signed in to the app</h1>');
    case '/main.js':
      res.writeHead(200, {'content-type': 'text/javascript'});
      return res.end(`
        const socket = new WebSocket(location.origin.replace('http', 'ws') + '/hmr', 'dev-hmr');
        socket.onopen = () => socket.send('live reload');
        const echoMessage = new Promise(resolve => socket.onmessage = event => resolve(event.data));
        const data = await fetch('/api/result').then(response => response.json());
        const echo = await echoMessage;
        let isolated = false;
        try { parent.document.body; } catch { isolated = true; }
        document.querySelector('#result').textContent = [data.text, echo, isolated, localStorage.length].join(' · ');
      `);
    case '/api/result':
      res.writeHead(200, {'content-type': 'application/json'});
      return res.end(JSON.stringify({text: 'absolute route works'}));
    case '/redirect':
      res.writeHead(302, {location: 'http://localhost:' + devApp.address().port + '/nested/page'});
      return res.end();
    case '/nested/page':
      res.writeHead(200, {'content-type': 'text/html'});
      return res.end('<h1>Nested route</h1>');
    default:
      res.writeHead(404);
      return res.end();
  }
});
const otherApp = createServer((req, res) => {
  upstreamRequests.push({path: 'other-app', ...req.headers});
  if (req.url === '/') {
    res.writeHead(302, {location: '/account'});
    return res.end();
  }
  res.writeHead(200, {'content-type': 'text/html'});
  return res.end('<h1>Second app</h1>');
});
const sockets = new WebSocketServer({server: devApp});
sockets.on('connection', (socket, req) => {
  upstreamRequests.push(req.headers);
  socket.on('message', data => socket.send('echo: ' + data));
});

try {
  const appPort = await listen(devApp);
  const otherPort = await listen(otherApp);
  const mainPort = await unusedPort();
  let previewPort = await unusedPort();
  while (previewPort === mainPort) previewPort = await unusedPort();
  const main = 'http://app.lezi.localhost:' + mainPort;
  const preview = 'http://preview.lezi.localhost:' + previewPort;
  server = Bun.spawn(['bun', 'run', 'server.ts'], {
    cwd: root,
    env: {...process.env, HOST: '127.0.0.1', PORT: String(mainPort),
      CODEX_HOME: profile, CODEX_WEBUI_PASSWORD: password,
      CODEX_WEBUI_PUBLIC_ORIGIN: main, CODEX_WEBUI_PREVIEW_ORIGIN: preview,
      CODEX_WEBUI_PREVIEW_LISTEN_PORT: String(previewPort), CODEX_WEBUI_PREVIEW_PORTS: [appPort, otherPort].join(',')},
    stdout: 'ignore', stderr: 'ignore',
  });
  const deadline = Date.now() + 15_000;
  while (!await fetch('http://127.0.0.1:' + mainPort + '/api/auth/status').then(res => res.ok, () => false)) {
    if (Date.now() >= deadline) throw new Error('Lezi did not start');
    await Bun.sleep(50);
  }

  browser = await chromium.launch({...launchOptions(), args: [
    '--host-resolver-rules=MAP *.lezi.localhost 127.0.0.1', '--no-proxy-server',
  ]});
  const browserContext = await browser.newContext();
  const page = await browserContext.newPage();
  const denied = await page.goto(preview);
  assert.equal(denied.status(), 401, (await denied.text()).slice(0, 400));
  await page.goto(main);
  const issue = port => fetch('/api/workspace/preview', {
    method: 'POST', headers: {'content-type': 'application/json'}, body: JSON.stringify({port}),
  }).then(response => response.status);
  assert.equal(await page.evaluate(issue, appPort), 401);
  const loggedIn = await page.evaluate(password => fetch('/api/auth/login', {
    method: 'POST', headers: {'content-type': 'application/json'}, body: JSON.stringify({password}),
  }).then(response => response.status), password);
  assert.equal(loggedIn, 200);
  assert.equal(await page.evaluate(issue, mainPort), 400);
  await page.reload();
  await page.waitForFunction(() => window.__codexWebuiDebug?.state.workspaceContext?.cwd);
  await page.locator('#toggleSidePanel').click();
  await page.locator('[data-side-panel-action="preview"]').click();
  assert.equal(await page.locator('#previewPort').inputValue(), String(appPort));
  const issued = page.waitForResponse(response => response.url().endsWith('/api/workspace/preview'));
  await page.locator('#previewForm button').click();
  const {url} = await (await issued).json();
  const ticket = new URL(url).hash.slice(1);
  assert.ok(ticket);
  const frame = page.frameLocator('#previewFrame');
  await frame.getByText('absolute route works · echo: live reload · true · 0').waitFor();
  await page.locator('#previewExternal').waitFor();
  assert.equal(await page.locator('#previewExternal').getAttribute('href'), preview);
  assert.ok(upstreamRequests.length >= 4);
  assert.ok(upstreamRequests.every(headers => !headers.cookie && !headers.authorization && !headers.referer));

  await frame.getByRole('link', {name: 'Deep link'}).click();
  await frame.getByRole('heading', {name: 'Nested route'}).waitFor();
  assert.ok(page.frames().some(frame => frame.url() === preview + '/nested/page'));

  const refusedReplay = await frame.getByRole('heading').evaluate(async (_element, ticket) => {
    const response = await fetch('/__lezi_preview/session', {
      method: 'POST', headers: {'content-type': 'application/json'}, body: JSON.stringify({ticket}),
    });
    return response.status;
  }, ticket);
  assert.equal(refusedReplay, 401);

  const actualFrame = await (await page.locator('#previewFrame').elementHandle()).contentFrame();
  await actualFrame.goto(preview + '/account');
  await frame.getByRole('heading', {name: 'Application sign in'}).waitFor();
  await frame.getByLabel('User').fill('demo');
  await frame.getByLabel('Password').fill('fixture-password');
  await frame.getByRole('button', {name: 'Sign in'}).click();
  await frame.getByRole('heading', {name: 'Signed in to the app'}).waitFor();
  assert.ok(!(await browserContext.cookies(preview)).some(cookie => cookie.name === 'upstream-test'));

  await page.locator('#previewForm button').click();
  await frame.getByRole('link', {name: 'Account'}).click();
  await frame.getByRole('heading', {name: 'Signed in to the app'}).waitFor();
  await page.locator('#previewPort').selectOption(String(otherPort));
  await page.locator('#previewForm button').click();
  await frame.getByRole('heading', {name: 'Second app'}).waitFor();
  assert.ok(upstreamRequests.filter(headers => headers.path === 'other-app').every(headers => !headers.cookie));

  await page.locator('#previewPort').selectOption(String(appPort));
  await page.locator('#previewForm button').click();
  await frame.getByRole('link', {name: 'Account'}).click();
  await frame.getByRole('heading', {name: 'Application sign in'}).waitFor();
  for (const headers of upstreamRequests.filter(headers => headers.cookie)) {
    assert.equal(headers.path, '/account');
    assert.equal(headers.cookie, 'upstream-test=logged-in; another-test=present');
  }

  const other = await browser.newPage();
  assert.equal((await other.goto(preview)).status(), 401);
  console.log('Preview: authenticated launch, isolated origin, absolute routes, redirects, WebSocket, and isolated manual sign-in passed');
} finally {
  await browser?.close();
  if (server) { server.kill(); await server.exited; }
  for (const socket of sockets.clients) socket.terminate();
  sockets.close();
  await Promise.all([devApp, otherApp].map(app => new Promise(resolve => app.close(resolve))));
  await rm(profile, {recursive: true, force: true});
}
