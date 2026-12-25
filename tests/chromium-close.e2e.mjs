import { createServer } from "node:http";
import { once } from "node:events";
import assert from "node:assert/strict";
import { setTimeout as delay } from "node:timers/promises";
import { connectMcp } from "./chromium-client.mjs";

assert.equal(process.env.ISOLATED_CHROMIUM_TEST, "1", "Requires a disposable Chromium worker");
const endpoint = new URL("/frame", process.env.LEZI_CHROMIUM_URL);
assert.equal(endpoint.hostname, "127.0.0.1");
const site = createServer((req, res) => res.end("<title>test</title>" + req.url));
site.listen(0, "127.0.0.1");
await once(site, "listening");
const url = "http://127.0.0.1:" + site.address().port;
const { request, close } = connectMcp();

async function call(name, args = {}) {
  const result = await request("tools/call", { name, arguments: args });
  assert.ok(!result.isError, JSON.stringify(result.content));
  return result.content.map(c => c.text).join("\n");
}

async function frameStatus() {
  await delay(550); // The worker caches a frame for 400 ms.
  const response = await fetch(endpoint, { headers: {
    authorization: "Bearer " + process.env.LEZI_CHROMIUM_TOKEN,
  } });
  await response.arrayBuffer();
  return response.status;
}

try {
  await call("browser_navigate", { url: url + "/first" });
  assert.equal(await frameStatus(), 200);
  await call("browser_tabs", { action: "new" });
  await call("browser_navigate", { url: url + "/second" });
  const result = await call("browser_close");
  const tabs = await call("browser_tabs", { action: "list" });
  assert.ok(!tabs.includes("/second"), tabs);
  assert.ok(tabs.includes("/first") && result.includes("/first"), result);
  await call("browser_close");
  assert.equal(await frameStatus(), 204);
  assert.ok(!(await call("browser_tabs", { action: "list" })).includes(url));
  await call("browser_navigate", { url: url + "/reopened" });
  assert.equal(await frameStatus(), 200);
  await call("browser_close");
  assert.equal(await frameStatus(), 204);
  console.log("Chromium tab close, last frame removal and reuse passed");
} finally {
  close();
  site.close();
  site.closeAllConnections();
}
