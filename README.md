# Lavendock

<img src="public/favicon.svg" width="56" alt="">

Lavendock is a self-hosted web interface for Codex CLI. Open Codex chats from a desktop or phone browser and work with the files, Git changes, and terminals on the machine running Lavendock.

[Русский](README.ru.md) · [简体中文](README-zh.md) · [Installation](docs/install.en.md)

![Lavendock showing a Codex conversation with Orion docked on the right](docs/assets/overview.png)

## Features

- **Dots integration.** Open **Dots** or type `/dots` to browse personal and shared Dots. Use `/dot` for the primary Dot. Text chat and history require a ChatGPT login in Codex. Drafts stay in this tab until reload. The Dots badge counts incoming unread messages. Viewing the latest messages in a focused chat marks them as read.
- Attach up to 10 files (20 MiB each) using the paperclip, paste or drag and drop. Files upload to the Dot room when you send. Live activity appears under the name when available. Personal Dot controls support pause, resume and a pause/resume cycle. This can interrupt work and does not guarantee a cloud machine reboot. On wide screens, dock Dots beside Codex or expand it again without losing your draft.
- Optional Linux executor for Dots is off by default. Set `LAVENDOCK_EXECUTOR_INSTALLATION` to a stable installation UUID and `LAVENDOCK_EXECUTOR_OWNER` to the signed-in user’s `owner` from the Dots list. `LAVENDOCK_EXECUTOR_NAME` sets the device name. Lavendock restarts the executor after failure. Pair the device separately in ChatGPT. A paired agent may run commands and access projects and the Codex profile as the service user. Remove the variables and restart to stop the executor. Revoke pairing separately. [Dots setup guide for Codex](docs/dots-setup.en.md) explains how to find or create a personal Dot and optionally pair the Linux host so the Dot can work on it.
- **Chat navigation.** Completed Codex answers have copy and quote buttons and show the reply time when available. The time on the left shows how long ago the last message arrived. Hover for the exact date. On desktop, drag the scrollbar on the left to move through loaded messages. Older messages load near the top. Use the down arrow to follow the latest reply. The Subagents panel shows parents and children.
- **Artifacts.** Find local links, generated images and changed files from loaded messages. Load earlier messages for more results or jump to the source. Preview images, PDFs and browser-supported audio and video from chat, artifacts or project files. Use Download when a format is unavailable.
- **Codex conversations.** Watch responses and command output as they arrive, reopen chat history, and search or pin chats grouped by project. Choose a model and reasoning effort, attach images, and read Markdown, code, math, and generated images in the conversation.
- **Control a running task.** Send a follow-up directly to the active turn or choose **Queue message** to send it later. Answer interactive questions by choosing an option or typing a reply. Review command and file-change approval requests, and see context usage in the composer.
- **Goals, agent tasks, and scheduling.** Use `/goal` to set, pause, or resume a conversation goal. Start independent tasks in parallel and track delegated agents, statuses, and pending approvals in the task panel. Choose reasoning effort and permissions for agent tasks and for one-off or daily scheduled runs. Scheduled runs default to read-only access and run without approval prompts.
- **Project files and terminals.** Browse and search your server-side project, edit text files in the side panel, and compare edits against the saved version. Upload or download files and folders, move items, and use integrated terminals to run commands in the project.
- **Git and change review.** Review an agent’s diff and open the affected files from it. The Git panel shows staged and unstaged diffs separately and supports local branches, staging, commits, fast-forward pulls, and pushes with destination confirmation.
- **App previews and agent browser.** With [preview configured](.env.example), open an app served from an allowed port on the host. With [Agent Chromium configured](deploy/chromium/README.md), follow the browser that Codex controls through Playwright MCP.
- **Settings and access.** The bottom-left menu shows Codex account controls, settings and connection status. Adjust agent profiles, edit `AGENTS.md` and `config.toml`, and work from a desktop or phone browser. The [installation guide](docs/install.en.md) covers password setup and remote access through an SSH tunnel or HTTPS proxy.

## Install

On a Linux host with Git, Bash, Docker Engine, and Docker Compose, open a clone of this repository and run:

```sh
bash scripts/build-release.sh
docker compose -f compose.release.yaml up -d
```

Open `http://127.0.0.1:8899`, create a Lavendock password, then sign in to Codex from Settings. For a remote server, use the SSH tunnel in the [installation guide](docs/install.en.md). Compose keeps your Codex profile, projects, and uploads in local volumes.

## License and credits

Lavendock is an independent fork of [Lezi Codex WebUI](https://github.com/lezi-fun/codex-webui), based on upstream commit `02ca1c7`. The source is available under the [MIT License](LICENSE). See [third-party notices](THIRD_PARTY_NOTICES.md) for bundled components. OpenAI and Codex are trademarks of their respective owners. Lavendock has no affiliation with OpenAI.
