# Agent Chromium

`browser_close` closes the current Playwright tab. Other tabs and the shared Chromium worker stay available. Closing the right panel only stops the viewer.

To run the regression test, start a disposable worker on loopback in the same network namespace as the test. Set `LEZI_CHROMIUM_URL` to `http://127.0.0.1:8910` and provide the worker's temporary `LEZI_CHROMIUM_TOKEN`. Run `ISOLATED_CHROMIUM_TEST=1 node tests/chromium-close.e2e.mjs` with dependencies installed. The test navigates and closes tabs. Use a fresh browser profile with no other clients.

Lezi exposes **Agent Chromium** in the right panel when the browser service is configured. Codex launches the included Playwright MCP client as `lezi_chromium`. The panel updates its view from the same headless Chromium instance while visible.

Build the browser image from the project root:

```sh
docker build -f deploy/chromium/Dockerfile -t lezi-chromium:0.5 .
```

Use a Lezi image built from this checkout. Add `compose.chromium.yaml` as a Compose override. Compose resolves the seccomp path from the primary Compose file. Place the existing `deploy/sandbox/seccomp.json` at `sandbox/seccomp.json` alongside it. The sidecar runs as a non-root user and uses Chromium’s namespace sandbox.

Set `LEZI_CHROMIUM_TOKEN` to a new random secret (for example, generate it with `openssl rand -hex 32`). The override passes the same token to both services. Keep the Chromium service port on the private Docker network and keep Lezi's password or access-token configuration enabled. If the primary Compose file uses named networks on `lezi`, preserve those networks alongside `lezi-chromium` in the override.

The browser profile lives in the sidecar's temporary filesystem and is shared by the MCP clients for that Lezi instance. Recreating the browser service discards that profile. Use one browser sidecar per Lezi deployment.
