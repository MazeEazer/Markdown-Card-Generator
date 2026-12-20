# Архитектура MD Card

Канонический исходник сайта — строка Markdown DSL в `sites.dsl`. `DocumentJson` — внутренняя модель редактора, проверок и React-рендера. Текущая реализация генерации — `mdcard-markdown-dsl-recovery` с точным промптом v18 и программными исправлениями v14. Публичный стенд и ранее опубликованные сайты могут работать на других версиях.

```mermaid
flowchart LR
    subgraph Browser["React / Vite"]
        Form["GenerateSiteDialog / PlaygroundPage"]
        Client["requestGeneratedSite"]
        Editor["SiteEditor / readDraft"]
        Render["Site / exportHtml"]
    end
    subgraph Functions["TatNet Functions / Deno"]
        Generate["generate-site / handleGenerate"]
        Publish["publish-site / deployStaticSite"]
    end
    Auth["Supabase Auth"]
    Model["GigaChat"]
    Sites["Supabase sites"]
    Runs["Supabase generation_runs"]
    Apps["TatNet Apps"]
    Auth -->|"JWT пользователя"| Client
    Form -->|"GenerateRequest"| Client
    Client -->|"POST JSON + Bearer JWT"| Generate
    Generate -->|"model + messages + параметры"| Model
    Model -->|"ModelReply через askGigaChat"| Generate
    Generate -->|"GenerationRun с датами записи"| Runs
    Generate -->|"JSON с dsl или причиной ошибки"| Client
    Client -->|"dsl: string"| Form
    Form -->|"DocumentJson или DSL для createSite"| Sites
    Sites -->|"Site.dsl: string"| Editor
    Editor -->|"dsl: string и тема при saveSite"| Sites
    Editor -->|"DocumentJson + ResolvedTheme"| Render
    Render -->|"HTML: string + siteId через publishSite"| Publish
    Auth -->|"JWT через callTatnetFunction"| Publish
    Publish -->|"gzip с index.html"| Apps
    Publish -->|"public_url: string"| Sites
```

`generate-site` возвращает черновик. Запись в `sites` выполняет клиент при создании или сохранении. Публикация запускается отдельно и отправляет уже собранный HTML.

## Организация исходников

| Область | Ответственность |
| --- | --- |
| [src/App.tsx](../src/App.tsx), [src/components](../src/components) | Переходы между списком и редактором, формы, изменение исходника, предпросмотр, подтверждение публикации |
| [src/hooks](../src/hooks), [src/contexts](../src/contexts) | Генерация на клиенте, очередь, чтение и запись сайтов, сессия Supabase Auth |
| [src/document/dsl.ts](../src/document/dsl.ts), [схемы](../src/document/schema), [validate.ts](../src/document/validate.ts) | Markdown ↔ модель, структура Zod, технические связи и диагностика |
| [src/document/generation](../src/document/generation) | Системный промпт, вызовы модели, разбор, восстановление, точечный ремонт, журнал |
| [src/document/domain](../src/document/domain) | Ссылки контактов и карт, часы, цены, оценки и цвет |
| [src/themes](../src/themes), [exportHtml.tsx](../src/lib/exportHtml.tsx) | Четыре темы, общий React-рендер, HTML, метаданные и JSON-LD |
| [supabase/functions](../supabase/functions), [supabase/tatnet-studio.sql](../supabase/tatnet-studio.sql) | HTTP-обработчики, адаптер GigaChat, публикация и SQL чистой установки |
| [scripts/legacy](../scripts/legacy), [tests](../tests), [experiments](../experiments) | Офлайн-совместимость, регрессии, протоколы и воспроизведение архивных цепочек |

## От описания к странице

```mermaid
flowchart LR
    Input["Описание бизнеса"]
    Chat["askGigaChat"]
    Decode["decodeModelDsl / readDsl"]
    Schema["documentSchema.safeParse"]
    Domain["checkModelDsl / validateDocument"]
    Serialize["serializeDsl"]
    Parse["requestGeneratedSite и readDraft / parseDsl"]
    Theme["Site"]
    HTML["exportHtml"]
    Static["Файл или пакет публикации"]
    Input -->|"description: string в пользовательском запросе"| Chat
    Chat -->|"ModelReply.text: string"| Decode
    Decode -->|"raw: поля шапки и sections: unknown[]"| Schema
    Schema -->|"DocumentJson после успешной схемы"| Domain
    Domain -->|"проверенный DocumentJson"| Serialize
    Serialize -->|"dsl: string в HTTP-ответе или sites.dsl"| Parse
    Parse -->|"DocumentJson + ResolvedTheme для предпросмотра"| Theme
    Parse -->|"DocumentJson + ResolvedTheme для экспорта"| HTML
    HTML -->|"props: DocumentJson + ResolvedTheme"| Theme
    HTML -->|"{ html: string, filename: string }"| Static
```

Синтаксис DSL проверяет парсер. Zod проверяет поля, типы и допустимые значения. `validateDocument` проверяет связи и техническое содержимое, например ширину таблиц, наличие канала для `primary` и известность машинного ключа удобства (предупреждение `amenity-unknown`). Технически допустимый `text` может содержать FAQ, который по правилам промпта следовало оформить как `accordion`. Допустимый реквизит может быть выдуманным. Генератор использует техническую валидацию при выборе результата. Затем `handleGenerate` сверяет происхождение структурированных каналов и ссылок шапки. Проверенный документ идёт в журнал и HTTP-ответ. Ручной редактор применяет обычную валидацию DSL.

В ветке восстановления `recoverModelDsl` вызывает `readDsl(source, true)`. При корректно разобранной остальной шапке лишние абзацы до ссылок и каналов переносятся в секцию `text` с диагностикой. Название, оформление и контакты проходят прежние проверки. Штатный строгий разбор такой исходник отклоняет. [Грамматика](DSL.md) · [Алгоритм генерации и ошибки](GENERATION.md).

## Редактор, хранение и публикация

- `useSites` читает записи владельца. При создании принимает `DocumentJson | string`, получает DSL, извлекает название и проверяет документ. При сохранении обновляет `name`, `dsl`, выбранную тему и `updated_at`. RLS ограничивает доступ владельцем. Чистая схема ссылается из `sites.user_id` на `auth.users`. Переходные базы могут сохранять исторические поля и связь через `profiles`. [Перенос прежних данных](DATA_MIGRATION.md).
- В `EditorPane` карточка «Основные данные сайта» показывает пять открытых групп полей из `HeaderFields`. `HeaderEditor` проверяет форму и передаёт поля в `serializeHeader`. Общий переключатель «Форма / Markdown DSL» используется для шапки и всех 11 типов секций. [Поля и скриншоты редактора](DSL.md#редактор-шапки).
- `readDraft` в `src/App.tsx` вызывает `parseDsl` и `validateDocument`. `parts` содержит исходник шапки и секций. Редактирование одного фрагмента проверяет, что остальные фрагменты не изменились. При ошибке исходный ввод остаётся, а предпросмотр показывает последний корректный документ. Несохранённые изменения формы требуют применения или отмены.
- `PreviewPane` и `exportHtml` используют `Site` и `ResolvedTheme`. `Site` выбирает Glass, Minimal, Noir или Vercel. `Sections` и `SectionBody` отображают секции в исходном порядке. Свободный Markdown выводит `react-markdown`, абзацы отзывов обрабатывает рендер секции отзывов. Карты и контактные действия строятся из полей модели.
- `exportHtml(data, resolved)` возвращает `{ html, filename }`. HTML содержит статическую React-разметку, CSS, метаданные, JSON-LD и скрипт часов при наличии секции `hours`. Для внешних фото, шрифтов и карт сохраняются ссылки на их ресурсы. При ошибке DSL последний корректный документ остаётся в предпросмотре. Экспорт и публикация блокируются. Отдельная кнопка скачивает обычный Markdown через `documentToMarkdown`, исходный DSL доступен в редакторе.
- `SiteEditor.handlePublish` требует сохранённый корректный документ и подтверждение. `publishSite(html, siteId)` отправляет `POST { siteId, html }` с JWT. Сервер проверяет владельца и предел **5 МиБ** в UTF-8. `deployStaticSite` отправляет gzip с `index.html`, ждёт сборку со статусом `success` и состоянием `live`, получает HTTPS-адрес. Сервер записывает `sites.public_url` и возвращает `{ url }`. Имя приложения `md-card-<siteId>` позволяет использовать его при повторной публикации. Удаление записи сайта не удаляет App. [Развёртывание](tatnet.md).

## Объём реализации

Подсчёт для итоговой реализации. Рабочий код — физические строки отслеживаемых TypeScript и TSX в `src/` и `supabase/functions/`.

| Файл | Строки |
| --- | ---: |
| `src/document/dsl.ts` | 447 |
| `src/document/generation/blocks.ts` | 123 |
| `src/document/generation/decode.ts` | 212 |
| `src/document/generation/generate.ts` | 219 |
| `src/document/generation/journal.ts` | 130 |
| `src/document/generation/prompt.ts` | 107 |
| **Шесть модулей** | **1 238** |
| **Весь рабочий код** | **8 499** |

[Девять схем архитектуры](ARCHITECTURE_GUIDE.md) · [Маршрут по коду для защиты](CODE_WALKTHROUGH.md) · [Контроль v12](../experiments/MD_CARD_V12_LIVE_CONTROL_RESULTS.md).
