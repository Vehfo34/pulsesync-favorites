# Архитектура аддона

`addon/script.js` — один IIFE без сборки. Точка входа — `psfavStart()` в конце файла: поднимает API-шину `psfavShim()` и запускает сканирование интерфейса.

## Слои

| Слой | Строки | Ключевые функции |
|---|---|---|
| API и авторизация | 40–246 | `readCreds`, `apiFetch`, `ownPlaylist`, `createFavoritesPlaylist`, `resolveKind` |
| Операции с «Избранным» | 247–346 | `addTrack`, `removeTrack`, `isSaved` |
| Звёзды в интерфейсе | 347–812 | `makeStar`, `placeStar`, `ensureRowStars`, `scan`, `scheduleScan`, `isOurMutation` |
| Страница «Избранное» | 993–1166 | `syncFavPageClass`, `applyFavPageParity`, `loadMetaCache` |
| Плеер и очередь | 1167–1372, 1693–1729 | `psApi`, `psPlayTrack`, `psQueueTrack`, `psDownloadTrack` |
| Контекстное меню | 1373–2023, 2538–2576 | `psfavOpenMenu`, пункты, подменю, обложки, тексты |
| Блок в «Коллекции» | 2024–2537 | `buildCollectionSection`, `fillCollectionSection`, `applyDownloadedIcon` |
| Лайки и счётчики | 2247–2332 | `paintRowHearts`, `setLikesHeaderCount` |

## Основные потоки

1. Старт: `psfavStart` → `psfavShim` → `scan` / `scheduleScan`.
2. Звезда: `makeStar` → `addTrack` или `removeTrack` → `apiFetch` → `paintAll`.
3. Блок «Избранное»: `scheduleBlockBuild` → `buildCollectionSection` → `prefetchBlockMeta` → `fillCollectionSection`.
4. Плеер: `psApi` → `psPlayTrack` / `psQueueTrack`.

## Ограничения

- Не менять порядок звёзд: за это отвечают `reorderStar` и `fixStarOrder`.
- Не ломать `isOurMutation`: защита от рекурсии MutationObserver.
- Запросы — только к `https://api.music.yandex.net`.
- Токен держать в памяти и не логировать.
