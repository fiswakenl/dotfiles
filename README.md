# dotfiles

Мои настройки. Раскладывает их [chezmoi](https://chezmoi.io), файлы лежат в `home/`.

## Новая машина

```sh
chezmoi init --apply fiswakenl && exec zsh -l
```

Если chezmoi ещё не установлен:

```sh
sh -c "$(curl -fsLS get.chezmoi.io/lb)" -- init --apply fiswakenl && exec zsh -l
```

`exec zsh -l` в конце сразу открывает новую оболочку: строка приглашения и `claude` работают без перезахода.

## Каждый день

Конфиги правятся прямо в репо, их просто коммитишь.

Секреты, `~/.ssh/config`, `~/.claude/CLAUDE.md` и скрипты в `~/.local/bin` лежат копиями. После правки:

```sh
chezmoi re-add
```

Новый файл:

```sh
chezmoi add <путь>
```

Новая программа:

```sh
brew bundle dump --force --file ~/dotfiles/Brewfile
```

## Восстановление SSH после смены сети (macOS)

Обычные SSH-туннели запускает launchd; список и параметры —
`home/.chezmoidata/services.yaml`. `network: true` включает туннель в
`tunnels status` / `tunnels restart`; `throttle: 2` задаёт интервал повторного
запуска. Проверки SSH 3 × 2 обнаруживают потерю связи примерно за 6 секунд.
Служба `tunnel-network-watch` подписана на адреса, маршруты и DNS macOS,
объединяет уведомления за секунду и перезапускает только SSH-туннели.
Swift нужен при установке/обновлении watcher, работающий бинарник автономен.
При смене сети возможна пауза до освобождения старого порта сервером;
время появления интернета/DNS добавляется к ней.

Применить изменения локально:

```sh
chezmoi --no-pager apply --parent-dirs --force ~/.local/bin/tunnels ~/.local/share/tunnels/network-watch.swift
chezmoi --no-pager apply --include scripts
```

Серверный drop-in хранится в `server/ssh-tunnels.conf`, раскатка с Mac:

```sh
~/dotfiles/server/deploy-ssh-tunnels.sh dev
```

Скрипт проверяет конфигурацию и перезагружает настройки sshd без обрыва
активных сессий; при ошибке восстанавливает предыдущий файл. Настройка
касается пользователей dev и dnk; другим остаются прежние таймауты.
Старые соединения получают новые параметры только при переподключении.

Если пропал прокси или помощник, в локальном Terminal:

```sh
~/.local/bin/tunnels status
~/.local/bin/tunnels restart
```

Команды не используют прокси и не требуют доступа к OpenAI. `status`
показывает состояние процессов, а не доступность сервисов за туннелем.
Логи — `~/Library/Logs/tunnel-network-watch.log` и `<имя службы>.log`.
Для ручного восстановления самого watcher:
`launchctl kickstart -k gui/$(id -u)/tunnel-network-watch`.
