# Bubblewrap в Docker

Профили проверяются на Linux x86_64 с Docker 29.9.3 и CLI 0.179.0. Они созданы из исходного seccomp и AppArmor Docker Engine, коммит Moby [`70efc0e31da3a115fc87574d1b786fa2b867c346`](https://github.com/moby/moby/commit/70efc0e31da3a115fc87574d1b786fa2b867c346), каталог `vendor/github.com/moby/profiles`. Лицензия Apache 2.0 приведена в `LICENSE-moby`.

- Seccomp сохраняет исходный список разрешений и отказ по умолчанию. Добавлены `clone` и `unshare` с запретом новых cgroup namespace, а также `mount`, `umount2` и `pivot_root`. Профиль рассчитан на x86_64.
- AppArmor использует исходные ограничения Docker на доступ к `/proc`, `/sys` и сетевым семействам. Правило монтирования изменено для вложенной песочницы. Разрешён `pivot_root`.
- Compose сбрасывает все Linux capabilities и включает `no-new-privileges`. Не следует добавлять `CAP_SYS_ADMIN`, отключать профили или пробрасывать Docker socket в Lezi.

Профили ослабляют исходные ограничения Docker на операции с namespace и монтирование, позволяя Codex создавать собственную песочницу. Используйте непривилегированного пользователя контейнера и приватное распространение монтирований. Повторно проверяйте конфигурацию при изменении версии Docker, ядра или CLI.

Для установки скопируйте каталог `sandbox` рядом с основным `compose.yaml` и загрузите именованный профиль на Ubuntu:

```bash
sudo install -m 0644 sandbox/lezi-bwrap.apparmor /etc/apparmor.d/lezi-bwrap
sudo apparmor_parser -r /etc/apparmor.d/lezi-bwrap
docker compose -f compose.yaml -f sandbox/compose.sandbox.yaml config --quiet
```

Проверка на одноразовом контейнере с новым профилем Codex и без сети:

```bash
docker run --rm --network none --cap-drop ALL \
  --security-opt no-new-privileges=true \
  --security-opt apparmor=lezi-bwrap \
  --security-opt seccomp=./sandbox/seccomp.json \
  -v "$PWD/sandbox/check-sandbox.sh:/check-sandbox.sh:ro" \
  --entrypoint bash IMAGE /check-sandbox.sh
```

Проверка выполняет реальные команды через `codex sandbox`: запись в рабочее пространство, отказ записи вне него, отказ записи в режиме чтения и отказ подключения к сокету, доступному снаружи песочницы. После успешного прогона подключайте дополнительный Compose-файл при обновлении Lezi. Для отката исключите дополнительный файл и пересоздайте сервис с исходной конфигурацией Docker.
