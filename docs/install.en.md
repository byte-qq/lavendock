# Install Lavendock from source

[Русский](install.md)

On Linux with Git, Bash, Docker Engine, and Docker Compose, clone the repository into a dedicated directory and run these commands from its root:

```sh
bash scripts/build-release.sh
docker compose -f compose.release.yaml up -d
```

Open `http://127.0.0.1:8899` on the Docker host and set a Lavendock password in the first-run wizard. For a remote server, run `ssh -L 8899:127.0.0.1:8899 user@server` and open the same URL on your computer. After signing in to Lavendock, use the settings screen to sign in to Codex separately.

Compose creates dedicated volumes for the Codex profile, projects, and uploads. The build uses the current Git commit as its source. For a second instance with its own profile, pass a different Compose project name with `-p` and set a different port with `LEZI_PORT`.

See the [Docker profiles](../deploy/sandbox/README.md) for running the nested Codex sandbox on supported Linux hosts. See the [image and profile procedure](desktop-cli.md#переключение) for upgrades and rollbacks.
