# План MD Card до 6 декабря 2026 года

Рефакторинг и ручная приёмка завершены. Ядро генерации совпадает с `f20c208` (v35, промпт D, `mdcard-json-direct-v3.1`). [Контроль v35](experiments/generation-d-final.md)

Локально прошли 1148 тестов Vitest, 32 теста Deno, TypeScript, сборка и 5 офлайн-сценариев v35. Первая и повторная публикации с записью `public_url` проверены на заглушках.

## Российская версия (ru-backend)

Фронтенд и две функции работают на TatNet. Ручная приёмка и полный сценарий на синтетических данных завершены. [Архитектура, тариф и ограничения](docs/tatnet.md)

## Запуск

В `.env.local` задать `VITE_SUPABASE_URL` и `VITE_SUPABASE_ANON_KEY` выбранного проекта. В браузер передавать только публичный ключ. Для проверки выпуска в рабочем проекте использовать отдельную синтетическую учётную запись и новый сайт.

```bash
npm ci
npm run dev       # http://localhost:5173
npm run build     # TypeScript и production-сборка
npm run preview   # http://localhost:4173
npm test -- tests/app/lib/v35Replay.test.ts tests/app/lib/generateQueue.test.ts tests/app/functions/publishSite.test.ts
```

## История выпуска и отката deploy-vercel

1. Сверить project ref, версию и JWT. Скачать активный `deploy-vercel` через `supabase functions download deploy-vercel --project-ref "$PROJECT_REF" --use-api`. Сохранить исходник, метаданные и контрольные суммы вне временной директории, проверить копию командой `deno check`.
2. В рабочем проекте использовать новый синтетический сайт с отдельным владельцем. До выпуска подтвердить доступ владельца, пустой `public_url` и отсутствие публикации по тестовому адресу.
3. Из чистой копии проверенного коммита выполнить `supabase functions deploy deploy-vercel --project-ref "$PROJECT_REF" --use-api`. Сверить JWT и метаданные остальных функций. Проверить отказ без JWT, затем две публикации с разным HTML. После каждой проверить HTTP 200, содержимое HTML, одинаковый URL и отдельное чтение `public_url`.
4. При критическом сбое повторить команду выпуска из каталога резервной копии на тот же project ref. Проверить JWT и скачать активный исходник для сравнения с копией. Supabase присваивает восстановленному исходнику новый номер версии. [Supabase CLI](https://supabase.com/docs/reference/cli/supabase-functions-download)

**Статус выпуска.** В рабочем проекте `tscyshpimbgoelliqhxu` активна `deploy-vercel` v6 из `ff51ff9`, JWT включён. Первая и повторная публикации [тестового сайта](https://md-card-6036089f.vercel.app) прошли. После каждой подтверждены HTTP 200, ожидаемый HTML и запись одного и того же `public_url`. Запрос без JWT вернул 401. Метаданные `generate-site` v35 и `get-site` v12 совпадают с исходными.

Резервная копия исходника v5, метаданные и `SHA256SUMS` хранятся в `~/Library/Application Support/MD Card Backups/deploy-vercel-v5-2026-12-01`. Следующий шаг — подготовить демонстрацию для защиты. [Журнал работ](CHANGELOG.md)
