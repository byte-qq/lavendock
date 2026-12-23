# Install Lavendock from source

[Русский](install.md)

On Linux with Git, Bash, Docker Engine, and Docker Compose, clone the repository into a dedicated directory and run these commands from its root:

```sh
bash scripts/build-release.sh
docker compose -f compose.release.yaml up -d
```

Open `http://127.0.0.1:8899` on the Docker host and set a Lavendock password in the first-run wizard. For a remote server, run `ssh -L 8899:127.0.0.1:8899 user@server` and open the same URL on your computer. After signing in to Lavendock, use the settings screen to sign in to Codex separately.

Compose creates dedicated volumes for the Codex profile, projects, and uploads. The build uses the current Git commit as its source. For a second instance with its own profile, pass a different Compose project name with `-p` and set a different port with `LEZI_PORT`.

See the [Docker profiles](../deploy/sandbox/README.md) for running the nested Codex sandbox on supported Linux hosts.

Compose uses a loopback port by default. Use Docker Engine 28 or later for this setup and set the Lavendock password before configuring a proxy. [Docker port publishing](https://docs.docker.com/engine/network/port-publishing/#publishing-ports)

## Optional HTTPS

For access through a hostname, run Nginx on the Docker host. Keep the Compose port bound to loopback. Set the Lavendock password locally before opening access through the proxy.

Place this configuration in Nginx’s `http` context, for example in `conf.d/lavendock.conf`. Replace the hostname and both certificate paths. Use a certificate trusted by your browser. The hostname can resolve only on your LAN.

```nginx
map $http_upgrade $lavendock_connection {
    default upgrade;
    ''      close;
}

server {
    listen 443 ssl;
    server_name lavendock.example.com;
    ssl_certificate /path/to/fullchain.pem;
    ssl_certificate_key /path/to/privkey.pem;

    location / {
        proxy_pass http://127.0.0.1:8899;
        proxy_http_version 1.1;
        proxy_set_header Host $http_host;
        proxy_set_header X-Forwarded-For $remote_addr;
        proxy_set_header X-Forwarded-Proto https;
        proxy_set_header Upgrade $http_upgrade;
        proxy_set_header Connection $lavendock_connection;
        proxy_read_timeout 3600s;
        proxy_buffering off;
        proxy_cookie_flags codex_webui_session secure;
    }
}
```

Run `nginx -t` before reloading. Open the HTTPS address and check sign-in and the chat connection. The same proxy handles WebSockets for chat and terminals. [Nginx WebSocket guide](https://nginx.org/en/docs/http/websocket.html)

## Back up before updating

From the repository root, use the Compose project name that owns your existing volumes. The example uses `lavendock`. Choose an unused local tag for the running image and record the Git revision and Compose settings. Stop the service before copying the volumes so the archive captures a consistent profile.

```sh
umask 077
archive=$(mktemp "$PWD/lavendock-backup.XXXXXXXX.tar.gz")
export LEZI_IMAGE=lezi-desktop:before-update
project=lavendock
docker tag "$(docker compose -p "$project" -f compose.release.yaml images -q lezi)" "$LEZI_IMAGE"
docker compose -p "$project" -f compose.release.yaml stop lezi
docker run --rm --network none --user 0:0 \
  -v "${project}_profile:/home/app/.codex:ro" \
  -v "${project}_workspace:/workspace:ro" \
  -v "${project}_uploads:/app/tmp:ro" \
  --entrypoint tar "$LEZI_IMAGE" \
  -czf - -C / home/app/.codex workspace app/tmp > "$archive" &&
  tar -tzf "$archive" > /dev/null && printf '%s\n' "$archive"
```

If the archive command fails, keep the previous backup. The archive can contain Codex credentials, chat history and project secrets. Store it privately. Once the archive is verified, start the service with `docker compose -p "$project" -f compose.release.yaml up -d` or proceed with the update. [Docker volume backup and restore](https://docs.docker.com/engine/storage/volumes/#back-up-restore-or-migrate-data-volumes)

## Restore and roll back

Restore your own archive into a fresh Compose project name on a free port. The example uses `lavendock-restored` on port `8901`. Pick a fresh name each time so existing data stays available.

```sh
export LEZI_IMAGE=lezi-desktop:before-update LEZI_PORT=8901
target=lavendock-restored
archive=/path/to/lavendock-backup.tar.gz
docker compose -p "$target" -f compose.release.yaml create
docker run --rm -i --network none --user 0:0 \
  -v "${target}_profile:/home/app/.codex" \
  -v "${target}_workspace:/workspace" \
  -v "${target}_uploads:/app/tmp" \
  --entrypoint tar "$LEZI_IMAGE" \
  -xzf - --numeric-owner --same-permissions -C / < "$archive"
docker compose -p "$target" -f compose.release.yaml up -d --no-build --pull never
```

Open `http://127.0.0.1:8901` and check sign-in, a known chat, a project file and an attachment.

To roll back on the original project when its volumes are compatible, use the saved image tag and the original Compose options and port.

```sh
LEZI_IMAGE=lezi-desktop:before-update docker compose -p "$project" \
  -f compose.release.yaml up -d --no-build --pull never lezi
```

If data changed incompatibly, keep the current volumes and use the restored instance with the previous image. Keep the previous image tag in your local Docker image store for as long as you need the rollback.
