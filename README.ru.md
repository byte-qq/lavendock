# Lavendock

<img src="public/favicon.svg" width="56" alt="">

Lavendock — веб-интерфейс для Codex CLI на своём сервере. Открывай чаты Codex с компьютера или телефона, работай с файлами, Git и терминалами на машине, где запущен Lavendock.

[English](README.md) · [简体中文](README-zh.md) · [Установка](docs/install.md) · [Дорожная карта](ROADMAP.md)

![Lavendock с демонстрационным чатом и изменениями в Git](docs/assets/overview.png)

## Возможности

- Чаты Codex с историей, ответами в реальном времени, выбором модели и запросами на подтверждение
- Дерево проекта, редактор файлов, просмотр изменений Git и встроенные терминалы
- Панель побочных задач и поддержка `/goal`
- Markdown, формулы и сгенерированные изображения в чате

## Установка

На Linux с Git, Bash, Docker Engine и Docker Compose открой локальный клон репозитория и выполни:

```sh
bash scripts/build-release.sh
docker compose -f compose.release.yaml up -d
```

Открой `http://127.0.0.1:8899`, задай пароль Lavendock, затем войди в Codex через настройки. Для удалённого сервера используй SSH-туннель из [инструкции](docs/install.md). Compose хранит профиль Codex, проекты и вложения в локальных томах.

## Лицензия и авторство

Lavendock — самостоятельный форк [Lezi Codex WebUI](https://github.com/lezi-fun/codex-webui) на базе коммита `02ca1c7`. Код распространяется по [лицензии MIT](LICENSE). Лицензии используемых компонентов перечислены в [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md). OpenAI и Codex — товарные знаки их владельцев. Lavendock не связан с OpenAI.
