# Lavendock

<img src="public/favicon.svg" width="56" alt="">

Lavendock is a self-hosted web interface for Codex CLI. Open Codex chats from a desktop or phone browser and work with the files, Git changes, and terminals on the machine running Lavendock.

[Русский](README.ru.md) · [简体中文](README-zh.md) · [Installation](docs/install.en.md)

![Lavendock showing a demo conversation and its Git diff](docs/assets/overview.png)

## Features

- **Chat navigation.** The time on the left shows how long ago the last message arrived. Hover for the exact date. On desktop, drag the scrollbar on the left to move through loaded messages. Older messages load near the top. Use the down arrow to follow the latest reply. The Subagents panel shows parents and children.
- **Artifacts.** Find local links, generated images and changed files from loaded messages. Load earlier messages for more results or jump to the source. Preview images, PDFs and browser-supported audio and video from chat, artifacts or project files. Use Download when a format is unavailable.
- **Codex conversations.** Watch responses and command output as they arrive, reopen chat history, and search or pin chats grouped by project. Choose a model and reasoning effort, attach images, and read Markdown, code, math, and generated images in the conversation.
- **Control a running task.** Queue a follow-up for later or use **Send now** to add it to the active turn. Answer interactive questions by choosing an option or typing a reply. Review command and file-change approval requests, and see context usage in the composer.
- **Goals, agent tasks, and scheduling.** Use `/goal` to set, pause, or resume a conversation goal. Start independent tasks in parallel and track delegated agents, statuses, and pending approvals in the task panel. Schedule one-off or daily runs with a project, prompt, and model.
- **Project files and terminals.** Browse and search your server-side project, edit text files in the side panel, and compare edits against the saved version. Upload or download files and folders, move items, and use integrated terminals to run commands in the project.
- **Git and change review.** Review an agent’s diff and open the affected files from it. The Git panel shows staged and unstaged diffs separately and supports local branches, staging, commits, fast-forward pulls, and pushes with destination confirmation.
- **App previews and agent browser.** With [preview configured](.env.example), open an app served from an allowed port on the host. With [Agent Chromium configured](deploy/chromium/README.md), follow the browser that Codex controls through Playwright MCP.
- **Settings and access.** Adjust agent profiles, edit `AGENTS.md` and `config.toml`, and work from a desktop or phone browser. The [installation guide](docs/install.en.md) covers password setup and remote access through an SSH tunnel or HTTPS proxy.

## Install

On a Linux host with Git, Bash, Docker Engine, and Docker Compose, open a clone of this repository and run:

```sh
bash scripts/build-release.sh
docker compose -f compose.release.yaml up -d
```

Open `http://127.0.0.1:8899`, create a Lavendock password, then sign in to Codex from Settings. For a remote server, use the SSH tunnel in the [installation guide](docs/install.en.md). Compose keeps your Codex profile, projects, and uploads in local volumes.

## License and credits

Lavendock is an independent fork of [Lezi Codex WebUI](https://github.com/lezi-fun/codex-webui), based on upstream commit `02ca1c7`. The source is available under the [MIT License](LICENSE). See [third-party notices](THIRD_PARTY_NOTICES.md) for bundled components. OpenAI and Codex are trademarks of their respective owners. Lavendock has no affiliation with OpenAI.
