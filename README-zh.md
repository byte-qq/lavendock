# Lavendock

[English](README.md) · [Русский](README.ru.md)

Lavendock 是一个可自行部署的 Codex CLI 网页界面，支持在桌面或手机浏览器中使用 Codex 对话、项目文件、Git 和终端。

在安装了 Git、Bash、Docker Engine 和 Docker Compose 的 Linux 主机上，进入已克隆的项目目录并运行：

```sh
bash scripts/build-release.sh
docker compose -f compose.release.yaml up -d
```

打开 `http://127.0.0.1:8899`，设置 Lavendock 密码，然后在设置中登录 Codex。远程访问说明请参阅[英文安装指南](docs/install.en.md)。

Lavendock 基于 [Lezi Codex WebUI](https://github.com/lezi-fun/codex-webui)（提交 `02ca1c7`），采用 [MIT 许可证](LICENSE)。其他组件的许可证见[第三方声明](THIRD_PARTY_NOTICES.md)。
