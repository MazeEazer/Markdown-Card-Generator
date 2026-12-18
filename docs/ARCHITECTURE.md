# Архитектура MD Card

Канонический исходник сайта — строка Markdown DSL в `sites.dsl`. `DocumentJson` — внутренняя модель редактора, проверок и React-рендера. Текущая реализация генерации описана для коммита `42e7801b2f297e8c67b75adc8c929e5fac9a12fb`. Публичный стенд и ранее опубликованные сайты могут работать на других версиях.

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
    Generate -->|"JSON с dsl или partial"| Client
    Client -->|"dsl: string или PartialDocument"| Form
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
    Domain["checkDocument / validateDocument"]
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

Синтаксис DSL проверяет парсер. Zod проверяет поля, типы и допустимые значения. `validateDocument` проверяет связи и техническое содержимое, например ширину таблиц и наличие канала для `primary`. Требования к смыслу, полноте и конфиденциальности остаются в промпте. [Грамматика](DSL.md) · [Алгоритм генерации и ошибки](GENERATION.md).

## Редактор, хранение и публикация

- `useSites` читает записи владельца. При создании принимает `DocumentJson | string`, получает DSL, извлекает название и проверяет документ. При сохранении обновляет `name`, `dsl`, выбранную тему и `updated_at`. RLS ограничивает доступ владельцем. Чистая схема ссылается из `sites.user_id` на `auth.users`. Переходные базы могут сохранять исторические поля и связь через `profiles`. [Перенос прежних данных](DATA_MIGRATION.md).
- `SiteEditor.readDraft` вызывает `parseDsl` и `validateDocument`. `parts` содержит исходник шапки и секций. Редактирование одного фрагмента проверяет, что остальные фрагменты не изменились. При ошибке исходный ввод остаётся, а предпросмотр показывает последний корректный документ. Несохранённые изменения формы требуют применения или отмены.
- `PreviewPane` и `exportHtml` используют `Site` и `ResolvedTheme`. `Site` выбирает Glass, Minimal, Noir или Vercel. `Sections` и `SectionBody` отображают секции в исходном порядке. Свободный Markdown выводит `react-markdown`, абзацы отзывов обрабатывает рендер секции отзывов. Карты и контактные действия строятся из полей модели.
- `exportHtml(data, resolved)` возвращает `{ html, filename }`. HTML содержит статическую React-разметку, CSS, метаданные, JSON-LD и скрипт часов при наличии секции `hours`. Для внешних фото, шрифтов и карт сохраняются ссылки на их ресурсы. При ошибке редактирования экспорт может использовать последний корректный предпросмотр.
- `SiteEditor.handlePublish` требует сохранённый корректный документ и подтверждение. `publishSite(html, siteId)` отправляет `POST { siteId, html }` с JWT. Сервер проверяет владельца и предел **5 МиБ** в UTF-8. `deployStaticSite` отправляет gzip с `index.html`, ждёт сборку со статусом `success` и состоянием `live`, получает HTTPS-адрес. Сервер записывает `sites.public_url` и возвращает `{ url }`. Имя приложения `md-card-<siteId>` позволяет использовать его при повторной публикации. Удаление записи сайта не удаляет App. [Развёртывание](tatnet.md).

[Маршрут по коду для защиты](CODE_WALKTHROUGH.md).
