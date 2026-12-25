import { spawn } from "node:child_process";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { createInterface } from "node:readline";
import { pipeline } from "node:stream/promises";

const require = createRequire(import.meta.url);
const cli = join(dirname(require.resolve("@playwright/mcp/package.json")), "cli.js");
const endpoint = new URL("/cdp", process.env.LEZI_CHROMIUM_URL);
endpoint.protocol = endpoint.protocol === "https:" ? "wss:" : "ws:";
const child = spawn(process.execPath, [
  cli, "--cdp-endpoint", endpoint.href,
  "--cdp-timeout", "5000",
], {
  env: {
    ...process.env,
    PLAYWRIGHT_MCP_CDP_HEADERS: `Authorization: Bearer ${process.env.LEZI_CHROMIUM_TOKEN}`,
  },
  stdio: ["pipe", "inherit", "inherit"],
});

// On shared CDP, Playwright MCP's browser_close only disconnects the client.
// Let MCP close its current tab and report the actual remaining tabs instead.
async function* requests() {
  for await (const line of createInterface({ input: process.stdin, crlfDelay: Infinity })) {
    let message;
    try {
      message = JSON.parse(line);
    } catch {
      yield line + "\n";
      continue;
    }
    if (message?.method === "tools/call" && message.params?.name === "browser_close") {
      message.params.name = "browser_tabs";
      message.params.arguments = { action: "close" };
      yield JSON.stringify(message) + "\n";
    } else {
      yield line + "\n";
    }
  }
}

pipeline(requests(), child.stdin).catch(() => child.kill());

for (const signal of ["SIGTERM", "SIGINT"]) process.on(signal, () => child.kill(signal));
child.on("exit", code => process.exit(code ?? 1));
