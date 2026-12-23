# Lavendock

<img src="public/favicon.svg" width="56" alt="">

Lavendock is a self-hosted web interface for Codex CLI. Open Codex chats from a desktop or phone browser and work with the files, Git changes, and terminals on the machine running Lavendock.

[Русский](README.ru.md) · [简体中文](README-zh.md) · [Installation](docs/install.en.md) · [Roadmap](ROADMAP.md)

![Lavendock showing a demo conversation and its Git diff](docs/assets/overview.png)

## Features

- Codex chats with streaming responses, conversation history, model selection, and approval prompts
- Project tree, file editor, Git diff review, and integrated terminals
- Side-task panel and support for `/goal`
- Markdown, math, and generated images in chat

## Install

On a Linux host with Git, Bash, Docker Engine, and Docker Compose, open a clone of this repository and run:

```sh
bash scripts/build-release.sh
docker compose -f compose.release.yaml up -d
```

Open `http://127.0.0.1:8899`, create a Lavendock password, then sign in to Codex from Settings. For a remote server, use the SSH tunnel in the [installation guide](docs/install.en.md). Compose keeps your Codex profile, projects, and uploads in local volumes.

## License and credits

Lavendock is an independent fork of [Lezi Codex WebUI](https://github.com/lezi-fun/codex-webui), based on upstream commit `02ca1c7`. The source is available under the [MIT License](LICENSE). See [third-party notices](THIRD_PARTY_NOTICES.md) for bundled components. OpenAI and Codex are trademarks of their respective owners. Lavendock has no affiliation with OpenAI.
