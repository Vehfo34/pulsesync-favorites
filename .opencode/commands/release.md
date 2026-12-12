---
description: Подготовить релиз аддона
---
Подготовь релиз версии $ARGUMENTS.

1. Обнови `version` в `addon/metadata.json` и добавь раздел `## Версия X.Y.Z: ...` в начало `CHANGELOG.md`.
2. Запусти `node tools/check.cjs` и убедись, что всё OK.
3. Покажи diff и дождись подтверждения.
4. После подтверждения: `git add -A`, commit `Release X.Y.Z`, push, тег `vX.Y.Z`, push тега.
5. GitHub Actions соберёт zip и создаст Release автоматически.

Не меняй код, если это не нужно для проверки.
