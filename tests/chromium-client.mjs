import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createInterface } from "node:readline";

export function connectMcp() {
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

  async function initialize() {
    await request("initialize", { protocolVersion: "2025-03-26", capabilities: {},
      clientInfo: { name: "lezi-chromium-test", version: "1" } });
    child.stdin.write(JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" }) + "\n");
  }
  let ready;
  return {
    async request(method, params) {
      await (ready ??= initialize());
      return request(method, params);
    },
    close() {
      child.kill();
      output.close();
    },
  };
}
