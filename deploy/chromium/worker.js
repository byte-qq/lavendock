import { timingSafeEqual } from "node:crypto";
import { mkdtemp, readFile } from "node:fs/promises";
import { join } from "node:path";

const token = process.env.LEZI_CHROMIUM_TOKEN || "";
if (token.length < 32) throw new Error("LEZI_CHROMIUM_TOKEN is required");
const credential = Buffer.from(`Bearer ${token}`);
const profile = await mkdtemp("/tmp/lezi-chromium-");
const browser = Bun.spawn([
  process.env.LEZI_CHROMIUM_EXECUTABLE || "/usr/bin/chromium", "--headless", "--disable-setuid-sandbox", "--no-first-run",
  "--disable-background-networking", "--disable-breakpad",
  "--remote-debugging-address=127.0.0.1", "--remote-debugging-port=0",
  "--window-size=1280,800", `--user-data-dir=${profile}`, "about:blank",
], { env: { HOME: "/tmp", PATH: "/usr/bin:/bin", LANG: "C.UTF-8" }, stderr: "inherit" });

async function browserSocket() {
  for (let attempt = 0; attempt < 100 && browser.exitCode === null; attempt++) {
    const address = await readFile(join(profile, "DevToolsActivePort"), "utf8").catch(() => "");
    const [port, path] = address.trim().split("\n");
    if (/^\d+$/.test(port) && path?.startsWith("/devtools/browser/")) return `ws://127.0.0.1:${port}${path}`;
    await Bun.sleep(100);
  }
  throw new Error("Chromium failed to start");
}

const endpoint = await browserSocket().catch(error => {
  browser.kill();
  throw error;
});

function captureFrame() {
  return new Promise((resolve, reject) => {
    const socket = new WebSocket(endpoint);
    const pending = new Map();
    let nextId = 0;
    let finished = false;
    const timeout = setTimeout(() => finish(new Error("Chromium frame timed out")), 3000);

    function finish(error, frame) {
      if (finished) return;
      finished = true;
      clearTimeout(timeout);
      for (const request of pending.values()) request.fail(error || new Error("Capture finished"));
      pending.clear();
      socket.close();
      if (error) reject(error);
      else resolve(frame);
    }

    function call(method, params, sessionId) {
      return new Promise((reply, fail) => {
        const id = ++nextId;
        pending.set(id, { reply, fail });
        socket.send(JSON.stringify({ id, method, params, sessionId }));
      });
    }

    socket.onmessage = event => {
      const { id, result, error } = JSON.parse(event.data);
      const request = pending.get(id);
      if (!request) return;
      pending.delete(id);
      if (error) request.fail(new Error(error.message));
      else request.reply(result);
    };
    socket.onerror = () => finish(new Error("Chromium is unavailable"));
    socket.onclose = () => finish(new Error("Chromium disconnected"));
    socket.onopen = async () => {
      try {
        const { targetInfos } = await call("Target.getTargets");
        const pages = targetInfos.filter(target => target.type === "page" && /^https?:/.test(target.url));
        const candidates = pages.slice(-12).reverse();
        if (!candidates.length) return finish(null, null);
        const sessions = await Promise.all(candidates.map(async ({ targetId }) => {
          try {
            const { sessionId } = await call("Target.attachToTarget", { targetId, flatten: true });
            const { result } = await call("Runtime.evaluate", {
              expression: "document.hasFocus()",
            }, sessionId);
            return { sessionId, focused: result.value === true };
          } catch {
            return null;
          }
        }));
        const page = sessions.find(item => item?.focused) || sessions.find(Boolean);
        if (!page) return finish(null, null);
        const { data } = await call("Page.captureScreenshot", { format: "jpeg", quality: 72, captureBeyondViewport: false }, page.sessionId);
        finish(null, Buffer.from(data, "base64"));
      } catch (error) {
        finish(error);
      }
    };
  });
}

let inFlight;
let lastFrame;
let captureFinishedAt = 0;

async function currentFrame() {
  if (Date.now() - captureFinishedAt < 400) return lastFrame;
  inFlight ??= captureFrame().then(frame => {
    lastFrame = frame;
    captureFinishedAt = Date.now();
    return frame;
  }).finally(() => { inFlight = undefined; });
  return inFlight;
}

const noStore = { "cache-control": "no-store", "x-content-type-options": "nosniff" };
const relay = Bun.serve({
  hostname: "0.0.0.0",
  port: Number(process.env.LEZI_CHROMIUM_PORT || 8910),
  async fetch(req, server) {
    const supplied = Buffer.from(req.headers.get("authorization") || "");
    if (req.headers.has("origin") || supplied.length !== credential.length || !timingSafeEqual(supplied, credential)) {
      return new Response(null, { status: 401 });
    }
    const url = new URL(req.url);
    if (req.method !== "GET") return new Response(null, { status: 405 });
    if (url.pathname === "/cdp") {
      if (server.upgrade(req, { data: { upstream: null, outgoing: [], queuedBytes: 0 } })) return;
      return new Response(null, { status: 426 });
    }
    if (url.pathname !== "/frame") return new Response(null, { status: 404 });
    try {
      const frame = await currentFrame();
      if (!frame) return new Response(null, { status: 204, headers: noStore });
      return new Response(frame, { headers: { ...noStore, "content-type": "image/jpeg" } });
    } catch {
      return new Response(null, { status: 503, headers: noStore });
    }
  },
  websocket: {
    maxPayloadLength: 8 * 1024 * 1024,
    backpressureLimit: 16 * 1024 * 1024,
    closeOnBackpressureLimit: true,
    open(client) {
      const upstream = new WebSocket(endpoint);
      client.data.upstream = upstream;
      upstream.onopen = () => {
        for (const message of client.data.outgoing) upstream.send(message);
        client.data.outgoing.length = 0;
        client.data.queuedBytes = 0;
      };
      upstream.onmessage = event => client.send(event.data);
      upstream.onerror = () => client.close(1011);
      upstream.onclose = () => client.close();
    },
    message(client, message) {
      const { upstream } = client.data;
      if (typeof message !== "string") return client.close(1003);
      if (upstream.readyState === WebSocket.OPEN) {
        if (upstream.bufferedAmount > 16 * 1024 * 1024) return client.close(1013);
        upstream.send(message);
      } else if (upstream.readyState === WebSocket.CONNECTING) {
        client.data.queuedBytes += Buffer.byteLength(message);
        if (client.data.queuedBytes > 8 * 1024 * 1024) return client.close(1009);
        client.data.outgoing.push(message);
      }
    },
    close(client) {
      client.data.upstream?.close();
    },
  },
});

for (const signal of ["SIGINT", "SIGTERM"]) {
  process.on(signal, () => {
    relay.stop(true);
    browser.kill();
  });
}

const exitCode = await browser.exited;
relay.stop(true);
process.exit(exitCode);
