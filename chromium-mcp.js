import { spawn } from "node:child_process";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";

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
  stdio: "inherit",
});

for (const signal of ["SIGTERM", "SIGINT"]) process.on(signal, () => child.kill(signal));
child.on("exit", code => process.exit(code ?? 1));
