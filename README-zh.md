# Lavendock

[English](README.md) · [Русский](README.ru.md)

Lavendock 是一个可自行部署的 Codex CLI 网页界面，支持在桌面或手机浏览器中使用 Codex 对话、项目文件、Git 和终端。

![Lavendock 中的 Codex 对话与右侧的 Orion 面板](docs/assets/overview.png)

## 功能

- **Dots 集成。** 打开 **Dots** 或输入 `/dots` 浏览个人和共享 Dot。输入 `/dot` 打开主 Dot。文字聊天和历史记录需要使用 ChatGPT 登录 Codex。草稿保留在当前标签页中，刷新后清除。 Dots 徽标显示未读的收到消息数。在活动窗口中查看聊天底部时，消息会标记为已读。
- 通过回形针、粘贴或拖放添加最多 10 个文件，每个不超过 20 MiB。发送时才上传到 Dot 聊天室。名称下方会显示可用的实时状态。个人 Dot 支持暂停、恢复以及暂停后恢复。这可能中断任务，且不保证重启云端计算机。 宽屏下可将 Dots 停靠在 Codex 旁边，再展开时仍会保留草稿。
- Linux 版 Dots 后台执行器默认关闭。将 `LAVENDOCK_EXECUTOR_INSTALLATION` 设为固定安装 UUID，将 `LAVENDOCK_EXECUTOR_OWNER` 设为当前用户 Dots 列表中的 `owner`，可用 `LAVENDOCK_EXECUTOR_NAME` 设置设备名称。Lavendock 会在进程异常退出后重启它。需在 ChatGPT 中单独绑定设备。绑定后智能体可用服务账户权限执行命令，并可能读取项目和 Codex 配置文件。移除变量并重启即可停止执行器，绑定需单独解除。 [供 Codex 使用的 Dots 设置指南](docs/dots-setup.md)说明如何查找或创建个人 Dot，以及怎样按需配对 Linux 主机以便 Dot 在上面执行任务。
- **聊天导航。** 已完成的 Codex 回复下方有复制和引用按钮，时间可用时也会显示。标题左侧显示距上一条消息的时间，悬停可查看具体日期和时间。在桌面端，拖动左侧滚动条可快速浏览已加载的消息。接近顶部时会加载更早的消息。点击向下箭头回到最新回复。在子智能体面板中查看父子关系。
- **成果文件。** 从已加载的消息中汇总回复中的本地链接、生成的图片和修改过的文件。可加载更早的消息或跳转到来源。聊天、成果文件和项目文件均可预览图片、PDF 和浏览器支持的音视频。无法预览时可下载文件。
- **Codex 对话。** 实时查看回复和命令输出，打开历史记录，按项目查找和置顶对话。可选择模型和推理强度、上传图片，并在对话中查看 Markdown、代码、公式和生成的图片。
- **控制正在运行的任务。** 后续消息默认立即发送到当前轮次，也可以选择 **加入队列** 稍后发送。可点击选项或输入文字来回答代理提问、确认命令和文件变更，并在输入框旁查看上下文用量。
- **目标、任务和调度。** 使用 `/goal` 设置、暂停或恢复对话目标。可并行运行独立任务，在任务面板中查看委派、状态和待确认操作。可为智能体任务以及单次或每日计划任务选择思考强度和访问权限。计划任务默认使用只读权限，并且运行时无需确认。
- **项目文件与终端。** 浏览和搜索服务端项目文件，在侧栏编辑文本并对比已保存版本。支持上传、下载和移动文件及文件夹，也可在内置终端中运行项目命令。
- **Git 与变更审阅。** 查看代理所做的变更并打开对应文件。Git 面板分别显示暂存区和工作区的差异，支持本地分支、暂存、提交、仅快进拉取和确认目标后的推送。
- **应用预览与代理浏览器。** [配置预览](.env.example)后，可打开服务器指定端口上的应用。[配置 Agent Chromium](deploy/chromium/README.md)后，可实时查看 Codex 通过 Playwright MCP 操作的浏览器。
- **设置与访问。** 左下角菜单提供 Codex 账户操作、设置和连接状态。可配置代理配置，编辑 `AGENTS.md` 和 `config.toml`，并通过桌面或手机浏览器访问。[英文安装指南](docs/install.en.md)介绍了密码设置以及通过 SSH 隧道或 HTTPS 代理进行远程访问的方法。

## 安装

在安装了 Git、Bash、Docker Engine 和 Docker Compose 的 Linux 主机上，进入已克隆的项目目录并运行：

```sh
bash scripts/build-release.sh
docker compose -f compose.release.yaml up -d
```

打开 `http://127.0.0.1:8899`，设置 Lavendock 密码，然后在设置中登录 Codex。远程访问说明请参阅[英文安装指南](docs/install.en.md)。

Lavendock 基于 [Lezi Codex WebUI](https://github.com/lezi-fun/codex-webui)（提交 `02ca1c7`），采用 [MIT 许可证](LICENSE)。其他组件的许可证见[第三方声明](THIRD_PARTY_NOTICES.md)。
