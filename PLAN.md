# План MD Card до 6 декабря 2026 года

Рефакторинг и ручная приёмка завершены. Ядро генерации совпадает с `f20c208` (v35, промпт D, `mdcard-json-direct-v3.1`). [Контроль v35](experiments/generation-d-final.md)

Локально прошли 1148 тестов Vitest, 32 теста Deno, TypeScript, сборка и 5 офлайн-сценариев v35. Первая и повторная публикации с записью `public_url` проверены на заглушках.

## Запуск

В `.env.local` задать `VITE_SUPABASE_URL` и `VITE_SUPABASE_ANON_KEY` тестового проекта. В браузер передавать только публичный ключ. Использовать тестовые аккаунты и синтетические данные.

```bash
npm ci
npm run dev       # http://localhost:5173
npm run build     # TypeScript и production-сборка
npm run preview   # http://localhost:4173
npm test -- tests/app/lib/v35Replay.test.ts tests/app/lib/generateQueue.test.ts tests/app/functions/deployVercel.test.ts
```

## Выпуск и откат deploy-vercel

1. Сверить целевой project ref и текущую версию `deploy-vercel`. До выпуска скачать активную функцию в отдельный каталог командой `supabase functions download deploy-vercel --project-ref "$PROJECT_REF" --use-api`. Сохранить исходники с зависимостями, версию, параметры JWT и точку входа. Зафиксировать предыдущий production deployment тестового сайта в Vercel. При отсутствии проверенной копии остановить выпуск.
2. Выпустить из чистого checkout проверенного коммита сначала на тестовый проект. Команда для одного проекта `supabase functions deploy deploy-vercel --project-ref "$PROJECT_REF" --use-api`. Сохранить проверку JWT и проверку владельца, использовать серверные секреты Vercel. После тестовой приёмки повторить только для `deploy-vercel` в production. Миграции и выпуск `generate-site` для этого не нужны.
3. При ложном успехе, непостоянном URL, ошибке доступа или росте сбоев повторно развернуть резервную копию `deploy-vercel` из отдельного каталога на тот же project ref с прежними настройками JWT. Проверить доступ владельца и отказ для чужого сайта. Если изменился опубликованный HTML, отдельно восстановить предыдущий deployment в Vercel. Проверить `public_url` затронутого сайта и исправить только при расхождении.
4. После выпуска записать версии функции до и после, результат проверки тестового сайта и статус `generate-site` v35 по метаданным, без вызова модели. [Supabase CLI](https://supabase.com/docs/reference/cli/supabase-functions-download) · [Откат в Vercel](https://vercel.com/docs/instant-rollback)

**Статус выпуска.** В доступном аккаунте виден только связанный рабочий проект. Его `deploy-vercel` остаётся на v5 с JWT, `generate-site` — на v35 с JWT. Копия активной функции и метаданные сохранены в `/tmp/mdcard-deploy-vercel-v5.ZCDM5w`. Следующий шаг — подтвердить отдельный тестовый project ref и доступ к тестовому сайту, затем пройти публикацию, повторную публикацию и чтение `public_url` после перезагрузки. После выпуска подготовить демонстрацию для защиты. [Журнал работ](CHANGELOG.md)
