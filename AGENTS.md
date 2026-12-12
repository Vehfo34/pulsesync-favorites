# PulseSync — Избранное

Репозиторий: `C:\Users\vehfo\Documents\deepseek-harness\default-workspace\ps-favorites-github`
Проект: legacy-аддон PulseSync для Яндекс Музыки — звезда «Избранное», блок в «Коллекции» и плейлист.

## Структура

- `addon/script.js` — основной код, один IIFE, ~113 КБ.
- `addon/script.css` — стили аддона.
- `addon/metadata.json` — id, версия, точка входа, разрешённые URL.
- `tools/reload.cjs` — dev-reload через локальный PulseSync (порт 2007).
- `docs/` — скриншоты, не код.
- `README.md` — краткое описание и установка.
- `CHANGELOG.md` — полная история версий; обновлять при релизе.

## Команды

```powershell
git status
git diff
git log -1 --oneline
node --check addon/script.js
node -e "JSON.parse(require('fs').readFileSync('addon/metadata.json','utf8')); console.log('metadata OK')"
node tools/reload.cjs "C:\Users\vehfo\Documents\deepseek-harness\default-workspace\ps-favorites-github\addon"
```

`reload.cjs` работает, только если запущен dev-сервер PulseSync на `127.0.0.1:2007`.

## Проверка

1. `node --check addon/script.js` — синтаксис.
2. Проверить `addon/metadata.json` и версию.
3. Перезагрузить аддон в PulseSync, открыть Яндекс Музыку.
4. Проверить: звезда в плеере/списках, блок «Избранное» в «Коллекции», добавление и снятие трека, запуск из блока.
5. Проверить, что в консоли нет ошибок, а `localStorage`/токены не логируются.

## Релиз

1. Обновить `version` в `addon/metadata.json` и `CHANGELOG.md`.
2. `git add -A && git commit -m "..."`; `git push`.
3. Поставить тег `vX.Y.Z`, запушить тег.
4. Собрать zip из `addon/` (три файла) и приложить к GitHub Release.

## Границы

- Источник истины — этот репозиторий; `%APPDATA%\PulseSync\addons\pulsesync-favorites` — только установленная копия.
- Не менять файлы в `AppData` без явной просьбы пользователя.
- Не добавлять токены, OAuth-ключи и содержимое `data.json` в репозиторий или заметки.
- Ходить только в `https://api.music.yandex.net`; внешние серверы не использовать.
- Сохранять legacy-стиль (ES5-совместимый IIFE, без сборки), если задача не требует иного.
- Не переписывать README/CHANGELOG и не менять версию без просьбы.

## Связано

- Заметка проекта: `C:\Users\vehfo\Vaults\Life\02 Проекты\PulseSync — Избранное.md`
- Карта проектов: `C:\Users\vehfo\Vaults\Life\ИИ\Карта проектов.md`
- Чат разработки: `C:\Users\vehfo\.dsh\sessions\--C-Users-vehfo-Documents-deepseek-harness-default-workspace--\session-00c2fda8-355e-4612-b2a5-bbcd888637b4\session.v4.jsonl.zstd`
