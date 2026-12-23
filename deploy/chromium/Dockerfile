ARG BUN_IMAGE=lezi-base:02ca1c7
FROM ${BUN_IMAGE} AS bun
FROM debian:trixie-slim
RUN apt-get update && apt-get install -y --no-install-recommends chromium ca-certificates fonts-liberation && rm -rf /var/lib/apt/lists/*
COPY --from=bun /usr/local/bin/bun /usr/local/bin/bun
COPY deploy/chromium/worker.js /usr/local/lib/lezi-chromium.js
USER 1000:1000
ENTRYPOINT ["bun", "/usr/local/lib/lezi-chromium.js"]
