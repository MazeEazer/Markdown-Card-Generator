# MD Card

MD Card — конструктор сайтов-визиток для ВКР «Разработка конструктора сайтов на основе языка разметки Markdown». Сайт можно создать из шаблона, описания бизнеса или исходника Markdown DSL. Редактор поддерживает формы и ручную правку DSL, 11 типов секций, четыре темы и адаптивный предпросмотр. Готовый черновик можно выгрузить в HTML. После сохранения сайт можно опубликовать на TatNet и обновлять по тому же URL.

Клиент использует React, TypeScript, Vite и Tailwind CSS. Markdown и директивы обрабатывает remark, структуру документа проверяет Zod. Supabase предоставляет Auth и PostgreSQL. Серверные функции Deno связывают приложение с GigaChat и TatNet Apps. Исходник хранится в `sites.dsl`. Редактор разбирает его в `DocumentJson` и использует общие React-компоненты для предпросмотра, экспорта и публикации.

| Каталог | Содержимое |
| --- | --- |
| `src/` | Клиент, редактор, темы, рендер и экспорт |
| `src/document/` | Грамматика, модель документа, проверки и генерация DSL |
| `supabase/` | SQL, миграции и функции генерации и публикации |
| `scripts/` | Сборка функций, перенос старых данных и локальная демонстрация |
| `tests/` | Регрессии DSL, API, сохранения, переноса и рендера |
| `docs/` | Технические руководства и материалы для защиты |

## Локальный запуск и сборка

Требуются Node.js 24 и npm. Для подключения к выбранному окружению создайте `.env.local` с публичными URL и ключом Supabase для браузера.

```dotenv
VITE_SUPABASE_URL=
VITE_SUPABASE_ANON_KEY=
VITE_TATNET_GENERATE_URL=
VITE_TATNET_PUBLISH_URL=
```

```bash
npm ci
npm run dev
npm test
npm run lint
npm run build
```

Vite по умолчанию открывает `http://localhost:5173`. Для входа и работы с сайтами нужен настроенный Supabase. `npm run build` проверяет типы и собирает клиент в `dist/`. Для локальной репетиции с подменой сервисов запустите `node scripts/demo.mjs`. [Сценарий демонстрации](docs/DEMO.md)

## Развёртывание

[Конструктор MD Card](https://md-card-ru.tatnet.app) · [Демонстрационный сайт «Лист и Вода»](https://md-card-ea84d032-e33d-4cda-bca.tatnet.app)

Соберите обе функции через `bash scripts/tatnet-functions.sh /tmp/mdcard-functions` и настройте их серверное окружение. Соберите клиент с публичными `VITE_*` и разместите содержимое `dist/` с `tatnet.json` в TatNet Apps. Порядок обновления существующего приложения и настройки окружений описан в [руководстве по TatNet](docs/tatnet.md). Статус текущего выпуска и действующего стенда указан в [отчёте о приёмке](docs/PRODUCTION_ACCEPTANCE.md).

## Документация для защиты

1. [Маршрут по исходному коду](docs/CODE_WALKTHROUGH.md) и [архитектурные схемы](docs/ARCHITECTURE.md).
2. [Грамматика Markdown DSL](docs/DSL.md) и [конвейер генерации](docs/GENERATION.md).
3. [Хранение и перенос данных](docs/DATA_MIGRATION.md) и [развёртывание на TatNet](docs/tatnet.md).
4. [Сценарий демонстрации](docs/DEMO.md) и [результаты приёмки](docs/PRODUCTION_ACCEPTANCE.md).

[Архив исследований](https://github.com/MazeEazer/Markdown-Card-Generator/tree/vkr-research-final/experiments)
