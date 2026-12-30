# Архитектура MD Card

Канонический исходник сайта хранится строкой в `sites.dsl`. Редактор, генератор и рендер используют внутреннюю модель `DocumentJson`. Тема, выбранная в панели редактора, и публичный URL хранятся в отдельных полях строки сайта.

## Границы системы

```mermaid
flowchart LR
    Auth["Supabase Auth"] -->|"сессия и JWT"| Browser["React / Vite"]
    Browser <-->|"чтение и запись сайтов владельца"| Sites["Supabase: sites"]
    Runs["Supabase: generation_runs"] -->|"чтение своего журнала в песочнице"| Browser
    Browser -->|"описание + JWT"| Gen["Deno: generate-site"]
    Gen <-->|"сообщения и ответ"| Model["GigaChat"]
    Gen -->|"проверка владельца при siteId"| Sites
    Gen <-->|"квота и запись журнала через service_role"| Runs
    Gen -->|"проверенный DSL или ошибка"| Browser
    Browser -->|"siteId, HTML и JWT"| Pub["Deno: publish-site"]
    Pub -->|"проверка владельца и запись public_url"| Sites
    Pub -->|"tar.gz с index.html"| Apps["TatNet Apps"]
    Apps -->|"сборка, статус и домен"| Pub
    Pub -->|"публичный URL"| Browser
```

`generate-site` возвращает черновик. Клиент сохраняет сайт в `sites` и открывает редактор. Публикация отправляет серверу HTML, собранный в браузере.

## Организация исходников

| Область | Ответственность |
| --- | --- |
| [main.tsx](../src/main.tsx), [App.tsx](../src/App.tsx), [components](../src/components) | Входная точка React, экраны, состояние редактора, формы и предпросмотр |
| [hooks](../src/hooks), [contexts](../src/contexts) | Сессия Auth, клиентская очередь генерации, чтение и запись сайтов |
| [document/dsl.ts](../src/document/dsl.ts), [schema](../src/document/schema), [validate.ts](../src/document/validate.ts) | Разбор и сериализация DSL, структура Zod, проверка технических связей |
| [document/generation](../src/document/generation), [document/domain](../src/document/domain) | Системный промпт, попытки и восстановление, журнал, общие правила для цен, часов, адресов и контактов |
| [themes](../src/themes), [exportHtml.tsx](../src/lib/exportHtml.tsx) | Четыре темы, общий React-рендер, автономный HTML и метаданные |
| [supabase/functions](../supabase/functions), [tatnet-studio.sql](../supabase/tatnet-studio.sql) | HTTP-обработчики, адаптер GigaChat, публикация в TatNet Apps, SQL чистой установки |
| [scripts](../scripts), [tests](../tests) | Сборка функций, локальная демонстрация, перенос старых данных и регрессии |

## Редактор и сохранение

```mermaid
flowchart LR
    Form["HeaderEditor / AddBlockDialog"] -->|"поля формы"| Fragment["serializeHeader / serializeSection"]
    Fragment -->|"DSL шапки или секции"| Change["SiteEditor.changeSource"]
    Text["Полный исходник или фрагмент"] -->|"строка DSL"| Change
    Change -->|"текущий исходник и предыдущий черновик"| Draft["readDraft: parseDsl и validateDocument"]
    Draft -->|"DocumentJson, при ошибке последний корректный"| Preview["PreviewPane"]
    Draft -->|"введённый текст и диагностика"| Editor["EditorPane"]
    Draft -->|"валидный DSL и выбранная тема при сохранении"| Save["useSites.saveSite"]
    Save -->|"name, dsl, theme, updated_at"| DB["sites"]
```

`readDraft` проверяет, что правка одного фрагмента сохранила остальные фрагменты. Порядок карточек соответствует порядку секций в DSL. При ошибке исходник остаётся в поле ввода, а предпросмотр сохраняет последнюю корректную модель. Ошибка DSL и неприменённые правки формы блокируют сохранение, выгрузку и публикацию. HTML можно выгрузить из корректного черновика. Для публикации нужно сначала сохранить сайт.

`useSites` проверяет DSL и извлекает название при создании и сохранении. При повторе сохранения готового результата генерации используется прежний UUID. При конфликте первичного ключа клиент читает строку этого UUID с фильтром по владельцу.

## Данные и права доступа

| Таблица | Назначение и доступ |
| --- | --- |
| `sites` | `id`, `user_id`, название, DSL, тема, URL и даты. RLS ограничивает чтение, создание, правку и удаление владельцем. Auth удаляет связанные сайты через внешний ключ с каскадом. |
| `generation_runs` | Один запуск с параметрами, исходом и этапами в `attempts JSONB`. Клиент читает свои записи по RLS. Сервер читает и добавляет журналы через `service_role`. Внешний ключ на сайт необязателен. При удалении сайта `site_id` становится `NULL`, при удалении владельца строки журнала удаляются. |

Функции проверяют JWT через Supabase Auth. Публикация и генерация с переданным `siteId` проверяют владельца с JWT пользователя. Ключ `service_role` используется функцией генерации для квоты и записи журнала. [SQL и перенос прежних данных](DATA_MIGRATION.md)

## Рендер, экспорт и публикация

```mermaid
flowchart LR
    Draft["DocumentJson и выбранная тема"] --> Resolve["resolveTheme"]
    Draft --> Preview["PreviewPane"]
    Resolve --> Preview
    Preview --> Site["Site: тема, Sections и ContactBar"]
    Draft --> Export["exportHtml"]
    Resolve --> Export
    Export -->|"рендер того же Site"| Site
    Site -->|"React-разметка при экспорте и публикации"| Static["renderToStaticMarkup"]
    Static -->|"HTML со стилями и метаданными"| Export
    Export -->|"HTML и имя файла"| File["handleExportHtml / saveAs"]
    Export -->|"HTML сохранённого сайта"| Request["handlePublish / publishSite"]
    Request -->|"HTML и siteId с JWT"| Tatnet["publish-site → packIndexHtml → TatNet Apps"]
```

`Site` выбирает Glass, Minimal, Noir или Vercel. `Sections` отображает разделы в исходном порядке, а `ContactBar` использует данные секции контактов. Изображение, загруженное в редактор, сжимается и хранится в исходнике как data URL. В экспортированном HTML встроены разметка, стили, метаданные, JSON-LD и при наличии секции часов скрипт расписания. Внешние изображения, карты и шрифты загружаются по ссылкам. Панель экспортирует HTML. Полный DSL доступен в редакторе.

Функция публикации принимает HTML до 5 МиБ в UTF-8. Она упаковывает `index.html`, ждёт успешную сборку в состоянии `live` и записывает `sites.public_url`. Имя приложения `md-card-<siteId>` позволяет повторно публиковать по прежнему адресу. Удаление строки сайта не удаляет приложение TatNet. [Эксплуатация на TatNet](tatnet.md)

[Маршрут по исходному коду](CODE_WALKTHROUGH.md) · [Грамматика](DSL.md) · [Генерация](GENERATION.md)
