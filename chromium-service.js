const maxFrameBytes = 4 * 1024 * 1024;

export function createChromiumService({ LEZI_CHROMIUM_URL, LEZI_CHROMIUM_TOKEN, CODEX_WEBUI_NODE }, wrapper) {
  if (!LEZI_CHROMIUM_URL && !LEZI_CHROMIUM_TOKEN) return null;
  const origin = LEZI_CHROMIUM_URL ? new URL(LEZI_CHROMIUM_URL) : null;
  if (!origin || !["http:", "https:"].includes(origin.protocol) || origin.username || origin.password || (LEZI_CHROMIUM_TOKEN?.length ?? 0) < 32) {
    throw new Error("Set a Chromium service URL and a token of at least 32 characters");
  }
  const frame = new URL("/frame", origin);
  const headers = { Authorization: `Bearer ${LEZI_CHROMIUM_TOKEN}` };

  return {
    codexArgs: [
      "-c", `mcp_servers.lezi_chromium.command=${JSON.stringify(CODEX_WEBUI_NODE || "node")}`,
      "-c", `mcp_servers.lezi_chromium.args=${JSON.stringify([wrapper])}`,
      "-c", 'mcp_servers.lezi_chromium.env_vars=["LEZI_CHROMIUM_URL","LEZI_CHROMIUM_TOKEN"]',
    ],
    async frame() {
      const response = await fetch(frame, { headers, redirect: "error", signal: AbortSignal.timeout(4500) });
      if (response.status === 204) return null;
      if (response.status !== 200 || response.headers.get("content-type") !== "image/jpeg" || !response.body) {
        await response.body?.cancel();
        throw new Error("Chromium frame unavailable");
      }
      const chunks = [];
      let size = 0;
      for await (const chunk of response.body) {
        size += chunk.length;
        if (size > maxFrameBytes) throw new Error("Chromium frame exceeds size limit");
        chunks.push(chunk);
      }
      return Buffer.concat(chunks, size);
    },
  };
}
