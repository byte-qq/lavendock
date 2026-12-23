# Установка Lavendock из исходников

[English](install.en.md)

На Linux с Git, Bash, Docker Engine и Docker Compose клонируй репозиторий в отдельную папку, открой её и выполни:

```sh
bash scripts/build-release.sh
docker compose -f compose.release.yaml up -d
```

Открой `http://127.0.0.1:8899` на хосте Docker и задай пароль Lavendock в мастере первого запуска. Для удалённого сервера можно открыть SSH-туннель командой `ssh -L 8899:127.0.0.1:8899 user@server` и перейти по тому же адресу на своём компьютере. После входа в Lavendock выполни отдельный вход в Codex через настройки интерфейса.

Compose создаёт собственные тома для профиля Codex, проектов и вложений. Исходники образа берутся из текущего Git-коммита. Чтобы запустить второй экземпляр с самостоятельным профилем, выбери имя проекта Compose через `-p` и задай другой порт через `LEZI_PORT`.

Для вложенной песочницы Codex на поддерживаемом Linux см. [профили Docker](../deploy/sandbox/README.md).

Compose по умолчанию открывает порт на loopback. Для этой схемы используй Docker Engine 28 или новее и задай пароль Lavendock до настройки прокси. [Документация Docker о публикации портов](https://docs.docker.com/engine/network/port-publishing/#publishing-ports)

## HTTPS по желанию

Для доступа по имени хоста запусти Nginx на том же сервере, что и Docker. Оставь порт из Compose на loopback. Задай пароль Lavendock локально перед открытием доступа через прокси.

Добавь конфигурацию в секцию `http` Nginx, например в `conf.d/lavendock.conf`. Замени имя хоста и оба пути к сертификату. Браузер должен доверять сертификату. Имя может разрешаться только внутри локальной сети.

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

Выполни `nginx -t` перед применением конфига. Открой HTTPS-адрес, проверь вход и соединение с чатом. Тот же прокси пропускает WebSocket для чата и терминалов. [Руководство Nginx по WebSocket](https://nginx.org/en/docs/http/websocket.html)

## Резервная копия перед обновлением

Из корня репозитория укажи имя проекта Compose, которому принадлежат существующие тома. В примере это `lavendock`. Выбери свободный локальный тег для работающего образа и запиши ревизию Git и параметры Compose. Останови сервис перед копированием томов, чтобы получить согласованный снимок профиля.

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

Если архивирование завершилось ошибкой, сохрани прошлую рабочую копию. В архиве могут быть данные входа Codex, история чатов и секреты проектов. Храни его в закрытом месте. После проверки архива запусти сервис через `docker compose -p "$project" -f compose.release.yaml up -d` или продолжи обновление. [Документация Docker по резервным копиям томов](https://docs.docker.com/engine/storage/volumes/#back-up-restore-or-migrate-data-volumes)

## Восстановление и откат

Распакуй свой архив в новый проект Compose на свободном порту. В примере это `lavendock-restored` на порту `8901`. Каждый раз выбирай свободное имя, чтобы сохранить доступ к существующим данным.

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

Открой `http://127.0.0.1:8901` и проверь вход, знакомый чат, файл проекта и вложение.

Чтобы откатить исходный проект с совместимыми томами, используй сохранённый тег образа и прежние параметры Compose, включая порт.

```sh
LEZI_IMAGE=lezi-desktop:before-update docker compose -p "$project" \
  -f compose.release.yaml up -d --no-build --pull never lezi
```

Если данные изменились несовместимым образом, сохрани текущие тома и используй восстановленный экземпляр с предыдущим образом. Оставь тег предыдущего образа в локальном хранилище Docker, пока нужен откат.
