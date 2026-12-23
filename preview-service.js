import {randomBytes} from 'node:crypto';
import {createServer, request} from 'node:http';
import {CookieJar} from 'tough-cookie';

const launcherPath = '/__lezi_preview/start';
const exchangePath = '/__lezi_preview/session';
const ticketAge = 30_000;
const sessionAge = 60 * 60_000;
const maxSessions = 64;
const relayTimeout = 60_000;
const blockedHeaders = new Set([
  'authorization', 'proxy-authorization', 'proxy-authenticate', 'cookie', 'set-cookie', 'referer',
  'connection', 'keep-alive', 'proxy-connection', 'transfer-encoding', 'upgrade', 'te', 'trailer',
  'forwarded', 'x-real-ip', 'x-original-url', 'x-rewrite-url', 'clear-site-data',
]);

function parseOrigin(value, name) {
  let url;
  try { url = new URL(value); } catch { throw new Error('Invalid ' + name); }
  if (!['https:', 'http:'].includes(url.protocol) || url.username || url.password ||
      url.pathname !== '/' || url.search || url.hash) throw new Error('Invalid ' + name);
  return url;
}

function parsePort(value) {
  const port = Number(value);
  if (!/^\d+$/.test(String(value)) || port < 1 || port > 65535) throw new Error('Invalid Preview port');
  return port;
}

function reply(res, status, message) {
  res.writeHead(status, {'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff'});
  res.end(message);
}

function filteredHeaders(source) {
  const nominated = (source.connection || '').toString().toLowerCase().split(',').map(name => name.trim());
  return Object.fromEntries(Object.entries(source).filter(([name]) =>
    !blockedHeaders.has(name) && !name.startsWith('x-forwarded-') && !nominated.includes(name)));
}

function locationFromUpstream(value, localOrigin, previewOrigin) {
  if (typeof value !== 'string') return value;
  // Leave relative redirects relative so they also work after a deep link.
  if (!/^(?:[a-z][a-z0-9+.-]*:|\/\/)/i.test(value)) return value;
  try {
    const url = new URL(value, localOrigin);
    if (url.origin === localOrigin || url.origin === localOrigin.replace('127.0.0.1', 'localhost')) {
      return previewOrigin + url.pathname + url.search + url.hash;
    }
  } catch { /* The browser handles an invalid redirect. */ }
  return value;
}

function storeAppCookies(jar, values, url) {
  if (!values?.length) return;
  for (const value of Array.isArray(values) ? values : [values]) {
    if (Buffer.byteLength(value) <= 4096) jar.setCookieSync(value, url, {ignoreError: true});
  }
  // The default memory store returns cookies in creation order.
  jar.store.getAllCookies((error, cookies) => {
    if (error) return;
    let size = cookies.reduce((total, cookie) => total + Buffer.byteLength(cookie.cookieString()) + 2, 0);
    for (const [index, cookie] of cookies.entries()) {
      if (cookies.length - index <= 32 && size <= 8192) break;
      jar.store.removeCookie(cookie.domain, cookie.path, cookie.key, () => {});
      size -= Buffer.byteLength(cookie.cookieString()) + 2;
    }
  });
}

function launcherDocument(frameOrigin, nonce) {
  return `<!doctype html><meta charset="utf-8"><title>Preview</title>
<p id="status">Opening preview…</p>
<script nonce="${nonce}">
const ticket = location.hash.slice(1);
history.replaceState(null, '', location.pathname);
if (!ticket) document.querySelector('#status').textContent = 'Open this preview from Lezi.';
else fetch('${exchangePath}', {
  method: 'POST', headers: {'Content-Type': 'application/json'}, body: JSON.stringify({ticket})
}).then(response => {
  if (!response.ok) throw new Error();
  parent.postMessage({type: 'lezi-preview-open'}, ${JSON.stringify(frameOrigin)});
  location.replace('/');
}).catch(() => {
  document.querySelector('#status').textContent = 'Preview session unavailable. Open it again from Lezi.';
});
</script>`;
}

export function createPreviewService(env, {appPort, host}) {
  if (!env.CODEX_WEBUI_PREVIEW_ORIGIN) return null;
  const app = parseOrigin(env.CODEX_WEBUI_PUBLIC_ORIGIN, 'CODEX_WEBUI_PUBLIC_ORIGIN');
  const preview = parseOrigin(env.CODEX_WEBUI_PREVIEW_ORIGIN, 'CODEX_WEBUI_PREVIEW_ORIGIN');
  if (app.hostname === preview.hostname || app.protocol !== preview.protocol) {
    throw new Error('Preview requires a distinct hostname using the same scheme as Lezi');
  }
  const listenPort = parsePort(env.CODEX_WEBUI_PREVIEW_LISTEN_PORT || 8900);
  const ports = new Set((env.CODEX_WEBUI_PREVIEW_PORTS || '').split(',').map(port => parsePort(port.trim())));
  if (listenPort === Number(appPort) || ports.has(listenPort) || ports.has(Number(appPort))) {
    throw new Error('Preview ports must not include a Lezi listener');
  }
  const secure = preview.protocol === 'https:';
  const cookie = secure ? '__Host-lezi_preview' : 'lezi_preview';
  const tickets = new Map(), sessions = new Map();
  const token = () => randomBytes(24).toString('base64url');

  function expire(key, session) {
    session.closed = true;
    clearTimeout(session.timer);
    for (const socket of session.sockets) socket.destroy();
    sessions.delete(key);
  }

  function cookieKey(req) {
    return req.headers.cookie?.split(';').map(value => value.trim())
      .find(value => value.startsWith(cookie + '='))?.slice(cookie.length + 1);
  }

  function activeSession(req) {
    const key = cookieKey(req);
    return key ? sessions.get(key) : undefined;
  }

  function validHost(req) {
    return req.headers.host?.toLowerCase() === preview.host;
  }

  function localRequest(req) {
    const origin = req.headers.origin;
    return req.headers['sec-fetch-site'] !== 'cross-site' && (origin == null || origin === preview.origin);
  }

  function safePath(req) {
    const path = req.url;
    return path?.startsWith('/') && !path.startsWith('//') && !path.includes('\\');
  }

  function requestOptions(req, session, websocket = false) {
    const {port, jar} = session;
    const headers = filteredHeaders(req.headers);
    headers.host = '127.0.0.1:' + port;
    headers['x-forwarded-host'] = preview.host;
    headers['x-forwarded-proto'] = preview.protocol.slice(0, -1);
    const appCookies = jar.getCookieStringSync(new URL(req.url, preview.origin), {sameSiteContext: 'strict'});
    if (appCookies) headers.cookie = appCookies;
    if (headers.origin === preview.origin) headers.origin = 'http://127.0.0.1:' + port;
    if (websocket) {
      headers.connection = 'Upgrade';
      headers.upgrade = 'websocket';
    }
    return {hostname: '127.0.0.1', port, path: req.url, method: req.method, headers, agent: false};
  }

  function forward(req, res, session) {
    const backend = 'http://127.0.0.1:' + session.port;
    const upstream = request(requestOptions(req, session), incoming => {
      if (!session.closed) {
        if (/"(?:cookies|\*)"/.test(incoming.headers['clear-site-data'] || '')) session.jar.removeAllCookiesSync();
        storeAppCookies(session.jar, incoming.headers['set-cookie'], new URL(req.url, preview.origin));
      }
      const headers = filteredHeaders(incoming.headers);
      if (headers.location) headers.location = locationFromUpstream(headers.location, backend, preview.origin);
      headers['cache-control'] = 'no-store';
      headers['referrer-policy'] = 'same-origin';
      headers['x-content-type-options'] = 'nosniff';
      const framePolicy = 'frame-ancestors ' + app.origin;
      headers['content-security-policy'] = headers['content-security-policy']
        ? [headers['content-security-policy'], framePolicy].flat()
        : framePolicy;
      res.writeHead(incoming.statusCode || 502, headers);
      incoming.on('error', () => res.destroy());
      incoming.pipe(res);
    });
    upstream.setTimeout(relayTimeout, () => upstream.destroy());
    upstream.on('error', () => {
      if (res.headersSent) res.destroy();
      else reply(res, 502, 'The Linux application is unavailable on port ' + session.port + '.');
    });
    req.on('error', () => upstream.destroy());
    res.on('close', () => upstream.destroy());
    req.pipe(upstream);
  }

  const server = createServer(async (req, res) => {
    if (!validHost(req) || !safePath(req) || !localRequest(req) || req.headers['service-worker']) return reply(res, 403, 'Preview origin unavailable.');
    if (req.url === launcherPath && req.method === 'GET') {
      const nonce = token();
      res.writeHead(200, {
        'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store', 'referrer-policy': 'no-referrer',
        'content-security-policy': `default-src 'none'; script-src 'nonce-${nonce}'; connect-src 'self'; frame-ancestors ${app.origin}`,
      });
      return res.end(launcherDocument(app.origin, nonce));
    }
    if (req.url === exchangePath && req.method === 'POST' && req.headers.origin === preview.origin) {
      const chunks = [];
      let size = 0;
      try {
        for await (const chunk of req.iterator({destroyOnReturn: false})) {
          size += chunk.length;
          if (size > 512) { req.resume(); return reply(res, 400, 'Invalid Preview ticket.'); }
          chunks.push(chunk);
        }
        const {ticket} = JSON.parse(Buffer.concat(chunks).toString('utf8'));
        const pending = tickets.get(ticket);
        if (!pending || pending.expires <= Date.now()) return reply(res, 401, 'Preview ticket expired.');
        tickets.delete(ticket);
        const previous = cookieKey(req);
        const active = previous ? sessions.get(previous) : undefined;
        if (active?.port === pending.port) {
          res.writeHead(204, {'cache-control': 'no-store'});
          return res.end();
        }
        if (active) expire(previous, active);
        if (sessions.size >= maxSessions) {
          const [old, value] = sessions.entries().next().value;
          expire(old, value);
        }
        const key = token();
        const session = {port: pending.port, jar: new CookieJar(), sockets: new Set(), timer: undefined, closed: false};
        session.timer = setTimeout(() => expire(key, session), sessionAge);
        session.timer.unref();
        sessions.set(key, session);
        res.writeHead(204, {'cache-control': 'no-store',
          'set-cookie': cookie + '=' + key + '; Path=/; HttpOnly; SameSite=Strict; Max-Age=3600' + (secure ? '; Secure' : ''),
        });
        return res.end();
      } catch {
        return reply(res, 400, 'Invalid Preview ticket.');
      }
    }
    const session = activeSession(req);
    if (!session) return reply(res, 401, 'Open this preview from Lezi.');
    forward(req, res, session);
  });

  server.on('upgrade', (req, socket, head) => {
    const close = () => socket.destroy();
    const session = activeSession(req);
    if (!validHost(req) || !safePath(req) || !localRequest(req) || !session ||
        req.headers.upgrade?.toLowerCase() !== 'websocket') return close();
    const upstream = request(requestOptions(req, session, true));
    upstream.setTimeout(10_000, () => upstream.destroy());
    upstream.on('error', close);
    upstream.on('response', response => { response.resume(); close(); });
    socket.on('error', () => upstream.destroy());
    socket.on('close', () => upstream.destroy());
    upstream.on('upgrade', (response, peer, upstreamHead) => {
      if (session.closed || socket.destroyed) { peer.destroy(); return close(); }
      storeAppCookies(session.jar, response.headers['set-cookie'], new URL(req.url, preview.origin));
      peer.setTimeout(0);
      session.sockets.add(socket);
      peer.on('error', close);
      peer.on('close', close);
      socket.on('close', () => { session.sockets.delete(socket); peer.destroy(); });
      const lines = ['HTTP/1.1 101 Switching Protocols', 'Connection: Upgrade', 'Upgrade: websocket'];
      for (const key of ['sec-websocket-accept', 'sec-websocket-protocol', 'sec-websocket-extensions']) {
        if (response.headers[key]) lines.push(key + ': ' + response.headers[key]);
      }
      socket.write(lines.join('\r\n') + '\r\n\r\n');
      if (upstreamHead.length) socket.write(upstreamHead);
      if (head.length) peer.write(head);
      socket.pipe(peer).pipe(socket);
    });
    upstream.end();
  });

  return {
    ports: [...ports],
    createTicket(req, port) {
      if (!Number.isInteger(port) || !ports.has(port) || req.headers.host?.toLowerCase() !== app.host) return null;
      const now = Date.now();
      for (const [key, pending] of tickets) if (pending.expires <= now) tickets.delete(key);
      if (tickets.size >= maxSessions) tickets.delete(tickets.keys().next().value);
      const value = token();
      tickets.set(value, {port, expires: now + ticketAge});
      return {url: preview.origin + launcherPath + '#' + value, origin: preview.origin};
    },
    listen() {
      return new Promise((resolve, reject) => {
        server.once('error', reject);
        server.listen(listenPort, host, resolve);
      });
    },
    close() {
      for (const [key, session] of sessions) expire(key, session);
      server.close();
    },
  };
}
