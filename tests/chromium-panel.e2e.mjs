import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createInterface } from "node:readline";
import { setTimeout as delay } from "node:timers/promises";
import { chromium } from "playwright";
import { launchOptions } from "./browser-runtime.mjs";

const { LEZI_CHROMIUM_URL: sidecar, LEZI_CHROMIUM_TOKEN: token, CHROMIUM_TEST_URL: base,
  CHROMIUM_TEST_PASSWORD: password, CHROMIUM_TEST_SITE: site } = process.env;
assert.ok(sidecar && token && base && password && site, "Missing Chromium test configuration");

const child = spawn(process.env.CODEX_WEBUI_NODE || "node",
  [new URL("../chromium-mcp.js", import.meta.url).pathname], { stdio: ["pipe", "pipe", "inherit"] });
const pending = new Map();
let nextId = 0;
const output = createInterface({ input: child.stdout });
output.on("line", line => {
  const message = JSON.parse(line);
  pending.get(message.id)?.(message);
});

async function request(method, params) {
  const id = ++nextId;
  const response = await new Promise((resolve, reject) => {
    const timeout = setTimeout(() => reject(new Error(`Timed out: ${method}`)), 15000);
    pending.set(id, message => {
      clearTimeout(timeout);
      resolve(message);
    });
    child.stdin.write(JSON.stringify({ jsonrpc: "2.0", id, method, params }) + "\n");
  }).finally(() => pending.delete(id));
  assert.ok(!response.error, JSON.stringify(response.error));
  return response.result;
}

async function frame(service, headers) {
  const response = await fetch(new URL(service, base), { headers });
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("content-type"), "image/jpeg");
  assert.equal(response.headers.get("cache-control"), "no-store");
  return Buffer.from(await response.arrayBuffer());
}

let browser;
try {
  assert.equal((await fetch(new URL("/frame", sidecar))).status, 401);
  assert.equal((await fetch(new URL("/frame", sidecar), {
    headers: { authorization: `Bearer ${token}`, origin: site },
  })).status, 401);
  assert.equal((await fetch(new URL("/api/chromium/frame", base))).status, 401);
  const auth = await fetch(new URL("/api/auth/login", base), {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ password }),
  });
  assert.ok(auth.ok, `Lezi login returned ${auth.status}`);
  const headers = { cookie: auth.headers.get("set-cookie").split(";")[0] };
  assert.equal((await fetch(new URL("/api/chromium/frame", base), {
    headers: { ...headers, "sec-fetch-site": "same-site" },
  })).status, 403);
  assert.equal((await fetch(new URL("/api/chromium/frame", base), { headers })).status, 204);

  const status = await fetch(new URL("/api/rpc", base), {
    method: "POST",
    headers: { ...headers, "content-type": "application/json" },
    body: JSON.stringify({ id: 1, method: "mcpServerStatus/list", params: {} }),
  });
  assert.ok(status.ok);
  const registry = await status.json();
  const server = registry.result?.data?.find(item => item.name === "lezi_chromium");
  assert.ok(server?.tools?.browser_navigate,
    `Lezi's Codex app-server did not register browser_navigate: ${JSON.stringify(registry)}`);

  await request("initialize", { protocolVersion: "2025-03-26", capabilities: {},
    clientInfo: { name: "lezi-chromium-test", version: "1" } });
  child.stdin.write(JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" }) + "\n");
  const tools = await request("tools/list", {});
  assert.ok(tools.tools.find(tool => tool.name === "browser_navigate"));

  let previous;
  for (const color of ["red", "blue"]) {
    const result = await request("tools/call", {
      name: "browser_navigate", arguments: { url: new URL(`/?color=${color}`, site).href },
    });
    assert.ok(!result.isError, JSON.stringify(result.content));
    await delay(550);
    const jpeg = await frame("/api/chromium/frame", headers);
    assert.deepEqual([...jpeg.subarray(0, 3)], [255, 216, 255]);
    if (previous) assert.notDeepEqual(jpeg, previous);
    previous = jpeg;
  }

  browser = await chromium.launch(launchOptions());
  for (const width of [1440, 390]) {
    const context = await browser.newContext({ viewport: { width, height: 800 } });
    try {
      const login = await context.request.post(new URL("/api/auth/login", base).href, { data: { password } });
      assert.ok(login.ok());
      const page = await context.newPage();
      const errors = [];
      page.on("pageerror", error => errors.push(error.message));
      let frames = 0;
      page.on("request", req => { if (req.url().endsWith("/api/chromium/frame")) frames++; });
      await page.goto(base);
      await page.locator("#toggleSidePanel").click();
      await page.locator('[data-side-panel-action="chromium"]').click();
      await page.waitForFunction(() => document.querySelector("#chromiumPanel img").naturalWidth > 0);
      assert.equal(await page.locator("#browserPanel").isVisible(), false);
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
      await page.locator("#closeSidePanel").click();
      const stopped = frames;
      await delay(650);
      assert.equal(frames, stopped);
      assert.deepEqual(errors, []);
    } finally {
      await context.close();
    }
  }
  console.log("Chromium MCP navigation, authenticated frames, desktop and mobile panel, and polling cleanup passed");
} finally {
  await browser?.close();
  child.kill();
  output.close();
}
