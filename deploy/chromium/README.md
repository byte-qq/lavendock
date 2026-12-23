# Agent Chromium

Lezi exposes **Agent Chromium** in the right panel when the browser service is configured. Codex launches the included Playwright MCP client as `lezi_chromium`. The panel updates its view from the same headless Chromium instance while visible.

Build the browser image from the project root:

```sh
docker build -f deploy/chromium/Dockerfile -t lezi-chromium:0.5 .
```

Use a Lezi image built from this checkout. Add `compose.chromium.yaml` as a Compose override. Compose resolves the seccomp path from the primary Compose file. Place the existing `deploy/sandbox/seccomp.json` at `sandbox/seccomp.json` alongside it. The sidecar runs as a non-root user and uses Chromium’s namespace sandbox.

Set `LEZI_CHROMIUM_TOKEN` to a new random secret (for example, generate it with `openssl rand -hex 32`). The override passes the same token to both services. Keep the Chromium service port on the private Docker network and keep Lezi's password or access-token configuration enabled. If the primary Compose file uses named networks on `lezi`, preserve those networks alongside `lezi-chromium` in the override.

The browser profile lives in the sidecar's temporary filesystem and is shared by the MCP clients for that Lezi instance. Recreating the browser service discards that profile. Use one browser sidecar per Lezi deployment.
