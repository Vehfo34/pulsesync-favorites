# PulseSync — Избранное

Репозиторий: `C:\Users\vehfo\Documents\deepseek-harness\default-workspace\ps-favorites-github`
Проект: legacy-аддон PulseSync для Яндекс Музыки — звезда «Избранное», блок в «Коллекции» и плейлист.

## Структура

- `addon/script.js` — основной код, один IIFE, ~113 КБ.
- `addon/script.css` — стили аддона.
- `addon/metadata.json` — id, версия, точка входа, разрешённые URL.
- `opencode.json` — ссылки на API Яндекс Музыки и MCP CodeGraph + Codanna (граф, символы, impact).
- `tools/check.cjs` — проверка аддона без зависимостей.
- `tools/code-map.cjs` — генератор `docs/CODE_MAP.md`.
- `tools/reload.cjs` — dev-reload через локальный PulseSync (порт 2007).
- `docs/ARCHITECTURE.md` — слои и потоки; `docs/CODE_MAP.md` — функции с номерами строк.
- `.opencode/commands/` — команды `/check`, `/map`, `/review-diff`, `/release`.
- `.github/workflows/` — проверка на push/PR и релиз по тегу `v*`.
- `README.md` — краткое описание и установка; `CHANGELOG.md` — история версий.

## MCP-инструменты

В проекте два локальных MCP-сервера. Имена инструментов в чате — с префиксом сервера:

- `codegraph.codegraph_explore` (`query`) — обзорный поиск по графу: как устроена фича, где символ, что связано. Возвращает граф и исходники.
- `codanna.find_symbol` (`name`) — точное определение, сигнатура, файл и строки.
- `codanna.find_callers` (`symbol_id` или имя) — кто вызывает символ.
- `codanna.get_calls` (`symbol_id` или имя) — что вызывает символ.
- `codanna.analyze_impact` (`symbol_name`/`symbol_id`, `max_depth`) — что затронет изменение.
- `codanna.search_symbols` (`query`, `kind`, `limit`) — нечёткий поиск символов.
- `codanna.search_documents` (`query`) — поиск по документации.
- `codanna.semantic_search_docs`, `codanna.semantic_search_with_context` — семантический поиск; в этом проекте не работает, пока в коде нет doc-комментариев.
- `codanna.get_index_info` — статистика индекса.

Правила:

1. Обзорный вопрос — сначала `codegraph.codegraph_explore`, затем точечные `codanna.*`.
2. Точная сигнатура, вызывающие, impact — `codanna.*`.
3. Писать ровно один префикс: `codegraph.codegraph_explore`, а не `codegraph.codegraph_codegraph_explore`.
4. При ошибке имени прочитать подсказку OpenCode и повторить с точным именем.
5. Не читать `addon/script.js` целиком, если вопрос закрывают MCP-инструменты.
6. Semantic-поиск не считать рабочим без doc-комментариев.

## Команды

```powershell
git status
git diff
git log -1 --oneline
node tools/check.cjs
node tools/code-map.cjs
node tools/reload.cjs "C:\Users\vehfo\Documents\deepseek-harness\default-workspace\ps-favorites-github\addon"
```

`reload.cjs` работает, только если запущен dev-сервер PulseSync на `127.0.0.1:2007`.
В чате доступны `/check` (проверка), `/map` (карта кода), `/review-diff` (ревью), `/release X.Y.Z` (релиз).

## Проверка

1. `node tools/check.cjs` — синтаксис, metadata, версия ↔ CHANGELOG, allowedUrls, отсутствие секретов.
2. Перезагрузить аддон в PulseSync, открыть Яндекс Музыку.
3. Проверить: звезда в плеере/списках, блок «Избранное» в «Коллекции», добавление и снятие трека, запуск из блока.
4. Проверить, что в консоли нет ошибок, а `localStorage`/токены не логируются.

## Готово, если

- `node tools/check.cjs` завершился с `0 fail`.
- `git diff` просмотрен: нет отладки, секретов и случайных правок.
- Версия в `metadata.json` совпадает с первым разделом `CHANGELOG.md`.
- Для правок интерфейса пройден ручной чек-лист из «Проверки».
- Крупные изменения (больше ~100 строк или рискованный рефакторинг) сделаны в отдельном worktree.

## Релиз

1. Обновить `version` в `addon/metadata.json` и `CHANGELOG.md`.
2. `git add -A && git commit -m "Release X.Y.Z"`; `git push`.
3. Поставить тег `vX.Y.Z` и запушить его.
4. GitHub Actions проверит аддон, соберёт zip и создаст Release автоматически. Вручную zip не собирать.

## Границы

- Источник истины — этот репозиторий; `%APPDATA%\PulseSync\addons\pulsesync-favorites` — только установленная копия.
- Не менять файлы в `AppData` без явной просьбы пользователя.
- Не добавлять токены, OAuth-ключи и содержимое `data.json` в репозиторий или заметки.
- Ходить только в `https://api.music.yandex.net`; внешние серверы не использовать.
- Сохранять legacy-стиль (ES5-совместимый IIFE, без сборки), если задача не требует иного.
- Не переписывать README/CHANGELOG и не менять версию без просьбы.
- Для вопросов по API сначала смотреть reference `yandex-music-api`, потом код.

## Связано

- Заметка проекта: `C:\Users\vehfo\Vaults\Life\02 Проекты\PulseSync — Избранное.md`
- Карта проектов: `C:\Users\vehfo\Vaults\Life\ИИ\Карта проектов.md`
- Чат разработки: `C:\Users\vehfo\.dsh\sessions\--C-Users-vehfo-Documents-deepseek-harness-default-workspace--\session-00c2fda8-355e-4612-b2a5-bbcd888637b4\session.v4.jsonl.zstd`
