# MD Card. Архитектура для изучения и защиты

Руководство описывает `mdcard-markdown-dsl-final`. В нём используется точный промпт v13 и сохранены программные исправления v14. Канонический исходник сайта — строка Markdown DSL в `sites.dsl`. `DocumentJson` используется в памяти для проверки, редактирования и вывода. [Итоговое решение и ограничения экспериментов](../experiments/MD_CARD_FINAL_GENERATION_RESULTS.md)

## 1. Общая архитектура

Схема показывает границы приложения, сервисов и хранения.

```mermaid
flowchart LR
    User["Пользователь"] -->|"описание, правки и команды"| Client["Клиент React"]
    Auth["Supabase Auth"] -->|"сессия и JWT"| Client
    Client <-->|"DSL, тема и метаданные"| DB["Supabase: sites и generation_runs"]
    Client <-->|"запрос и черновик DSL"| Gen["TatNet Function: generate-site"]
    Gen <-->|"сообщения и ответ модели"| Model["GigaChat"]
    Gen -->|"журнал попыток"| DB
    Client -->|"siteId, HTML, JWT"| Pub["TatNet Function: publish-site"]
    Pub -->|"пакет с index.html"| Apps["TatNet Apps: файловый пакет и сайт"]
    Pub -->|"public_url"| DB
    Apps -->|"статическая страница по HTTPS"| User
```

[App.tsx](../src/App.tsx) собирает интерфейс. Генерация реализована в [generate-site](../supabase/functions/generate-site/index.ts), публикация — в [publish-site](../supabase/functions/publish-site/index.ts). Файлы публикации передаются в TatNet Apps архивом, а локальный HTML-экспорт сохраняется на устройстве пользователя. Изображение, загруженное в редактор, сжимается `compressImage` и хранится в DSL как data URL. Внешние изображения остаются ссылками. Отдельный бакет Supabase Storage приложение не использует. [Сжатие изображений](../src/lib/imageCompress.ts)

## 2. Жизненный цикл сайта

Схема отделяет создание черновика от последующих операций с сайтом.

```mermaid
flowchart LR
    Desc["Описание бизнеса"] -->|"GenerateRequest"| Handle["handleGenerate"]
    Handle -->|"проверенный DSL / partial"| Dialog["GenerateSiteDialog"]
    Dialog -->|"при необходимости имя, затем DSL"| Create["createSite"]
    Create -->|"строка в sites.dsl"| Edit["SiteEditor"]
    Edit -->|"изменённый DSL"| Save["saveSite"]
    Save -->|"сохранённая версия"| Edit
    Edit -->|"DocumentJson"| Preview["PreviewPane"]
    Edit -->|"DocumentJson и тема"| Export["exportHtml"]
    Export -->|"HTML и имя файла"| File["Скачивание"]
    Export -->|"HTML и идентификатор сайта"| Publish["publishSite"]
```

[GenerateSiteDialog.tsx](../src/components/GenerateSiteDialog.tsx) открывает редактор после сохранения. Для восстановленного черновика без имени сначала требуется название. Обработчики создания и сохранения находятся в [useSites.ts](../src/hooks/useSites.ts). Предпросмотр использует состояние редактора, а публикация запускается отдельно для сохранённого корректного документа.

## 3. Алгоритм генерации

Схема показывает ветви проверки и восстановления. Точные исходы и сообщения перечислены в [GENERATION.md](GENERATION.md).

```mermaid
flowchart TD
    Start["generateSite: первичный запрос"] -->|"ModelReply"| Finish{"Полный ответ доступен?"}
    Finish -->|"ответ с текстом"| Parse["decodeModelDsl: синтаксис DSL"]
    Finish -->|"ошибка / занятость / отказ"| End["Исход запуска по причине"]
    Parse -->|"поля документа"| Zod["documentSchema.safeParse"]
    Zod -->|"DocumentJson"| Validate["checkDocument / validateDocument"]
    Validate -->|"допустимый кандидат"| Choose["Выбор результата"]
    Parse -->|"ошибка DSL"| Recover["recoverModelDsl: запасной документ"]
    Zod -->|"ошибка схемы"| Recover
    Validate -->|"блокирующая диагностика"| Recover
    Recover -->|"ответ целый, ошибка локализуется"| Patch["inspectDsl / applyBlockRepair: до 2 замен"]
    Recover -->|"нелокализуемая ошибка или ремонт не удался"| Retry["Полный повтор при наличии бюджета"]
    Recover -->|"обрезан или лимит исчерпан"| Choose
    Patch -->|"документ после подстановки"| Parse
    Patch -->|"замена отклонена"| Retry
    Retry -->|"ModelReply"| Finish
    Retry -->|"бюджет исчерпан"| Choose
    Choose -->|"document / partial / ошибка"| Log["GenerationResult"]
```

[generate.ts](../src/document/generation/generate.ts) ограничивает число полных запросов двумя, считая первичный, и выделяет до двух точечных запросов на запуск. Схема показывает возможные пути. При обрезке полного ответа оценивается доступное содержимое и прекращаются дальнейшие попытки. Среди восстановленных вариантов именованный документ предпочтительнее безымянного. При одинаковой готовности сравнивается объём сохранённых текстовых полей. Этот критерий не проверяет достоверность фактов.

## 4. Модули конвейера

Стрелки показывают, кто вызывает модуль и что передаёт.

```mermaid
flowchart LR
    H["handler.ts: handleGenerate"] -->|"описание, модель, адаптер"| G["generate.ts: generateSite"]
    G -->|"ниша"| P["prompt.ts: buildSystemPrompt"]
    G -->|"ответ модели"| D["decode.ts: decodeModelDsl / recoverModelDsl"]
    G -->|"повреждённый DSL и ответ на ремонт"| B["blocks.ts: inspectDsl / applyBlockRepair"]
    D -->|"строка"| DSL["dsl.ts: readDsl / serializeDsl"]
    B -->|"диапазоны секций"| DSL
    D -->|"поля документа"| Z["schema: Zod"]
    B -->|"поля секции"| Z
    P -->|"чтение допустимых значений"| Z
    G -->|"DocumentJson"| V["validate.ts: validateDocument"]
    B -->|"поля секции"| V
    D -->|"восстановленный документ"| V
    H -->|"GenerationResult и контекст"| J["journal.ts: buildGenerationRun"]
    J -->|"DocumentJson для записи"| DSL
```

Оркестратор получает `ChatModel` через параметр. Это позволяет в офлайн-проверке подставлять записанные ответы. Парсер отвечает за преобразование DSL, схемы — за структуру, валидатор — за технические связи и предупреждения. Журнал фиксирует попытки и принятый DSL. [Маршрут по функциям](CODE_WALKTHROUGH.md)

## 5. Преобразование данных

Схема показывает представления данных на пути к HTML.

```mermaid
flowchart LR
    A["Описание бизнеса"] -->|"строка в messages"| B["askGigaChat"]
    B -->|"ModelReply.text: Markdown DSL"| C["Remark: markdown.parse"]
    C -->|"AST с позициями"| D["readDsl: поля шапки и секций"]
    D -->|"структура для Zod"| E["documentSchema: DocumentJson"]
    E -->|"DocumentJson и ResolvedTheme"| F["Site и React-компоненты"]
    F -->|"React-дерево для exportHtml"| G["renderToStaticMarkup"]
    G -->|"строка разметки"| I["HTML с CSS, метаданными и JSON-LD"]
```

[Парсер](../src/document/dsl.ts) использует позиции AST для диагностики и диапазонов редактирования. `serializeDsl` возвращает каноническую строку для API или хранения. [Штатный HTML-экспорт](../src/lib/exportHtml.tsx)

## 6. Редактор

Схема показывает, как два режима правки сходятся в общем состоянии.

```mermaid
flowchart LR
    Form["EditorPane: HeaderEditor / AddBlockDialog"] -->|"поля после проверки"| Serialize["serializeHeader / serializeSection"]
    Serialize -->|"обновлённый DSL"| Change["SiteEditor: changeSource"]
    Text["Полный DSL или DSL фрагмента"] -->|"строка и DslFragment"| Change
    Change -->|"source и прошлое состояние"| Draft["readDraft: parseDsl / validateDocument"]
    Draft -->|"DocumentJson или последний корректный"| Preview["PreviewPane"]
    Draft -->|"исходник и диагностика"| Text
    Draft -->|"при корректном состоянии: DSL и тема"| Save["useSites.saveSite"]
```

Форма и Markdown DSL работают с одной моделью. При ошибке исходник остаётся доступным для исправления, а предпросмотр показывает последний корректный документ. Правка фрагмента сверяет, что остальные блоки не изменились. [EditorPane.tsx](../src/components/EditorPane.tsx) · [App.tsx](../src/App.tsx)

## 7. Рендеринг и темы

Схема показывает общие компоненты предпросмотра и экспорта.

```mermaid
flowchart LR
    Doc["DocumentJson и настройка темы"] -->|"свойства оформления"| Resolve["resolveTheme"]
    Doc -->|"модель"| Site["Site"]
    Resolve -->|"ResolvedTheme"| Site
    Site -->|"тема и свойства"| Theme["Glass / Minimal / Noir / Vercel"]
    Theme -->|"секции в порядке документа"| Sections["Sections / SectionBody"]
    Site -->|"контакты"| Bar["ContactBar"]
    Sections -->|"React-разметка"| View["PreviewPane / exportHtml"]
    Bar -->|"React-разметка"| View
```

[themeEngine.ts](../src/lib/themeEngine.ts) вычисляет тему и цвета. [Site.tsx](../src/themes/Site.tsx) выбирает тему и добавляет мобильную панель связи. [Sections.tsx](../src/themes/shared/Sections.tsx) исключает из раздела контактов ссылки, уже присутствующие в шапке или поддерживаемых секциях. Один React-рендер используется для предпросмотра и экспортируемой страницы.

## 8. API и хранение данных

Схема показывает, где выполняются проверка прав и запись данных.

```mermaid
flowchart LR
    Auth["Supabase Auth"] -->|"JWT"| Client["useSites / callTatnetFunction"]
    Client <-->|"чтение и запись строк владельца"| Sites["sites с RLS"]
    Client -->|"POST описание и JWT"| Generate["handleGenerate"]
    Generate -->|"проверка владельца при siteId"| Sites
    Generate -->|"учёт квоты и запись запуска"| Runs["generation_runs"]
    Client -->|"POST siteId и HTML с JWT"| Publish["publish-site"]
    Publish -->|"проверка владельца и запись public_url"| Sites
```

Браузер создаёт и обновляет записи через `useSites`. Серверные функции получают JWT и проверяют владельца при работе с указанным сайтом. Записи `generation_runs` содержат попытки и версии. Запись журнала использует сервисную роль, чтение клиентом ограничено владельцем. Журнал генерации сам по себе не подтверждает сохранение сайта. [SQL](../supabase/tatnet-studio.sql) · [Клиент функций](../src/lib/tatnetFunctions.ts)

## 9. Экспорт и публикация

Схема показывает развилку между локальным файлом и статическим сайтом.

```mermaid
flowchart LR
    Editor["SiteEditor"] -->|"DocumentJson и ResolvedTheme"| Export["exportHtml"]
    Export -->|"HTML и filename"| Download["handleExportHtml / saveAs"]
    Export -->|"HTML для сохранённого сайта"| Request["handlePublish / publishSite"]
    Request -->|"POST siteId, html и JWT"| Function["publish-site: проверка владельца и размера"]
    Function -->|"байты HTML"| Package["packIndexHtml"]
    Package -->|"tar.gz с index.html"| Apps["deployStaticSite / TatNet Apps"]
    Apps -->|"состояние live и домен"| Function
    Function -->|"public_url"| DB["sites"]
    Function -->|"{ url }"| Editor
```

Экспорт формирует файл на клиенте. Публикация принимает до 5 МиБ HTML в UTF-8. Имя приложения выводится из `siteId`, поэтому повторная публикация находит то же приложение. URL записывается после успешной сборки и получения домена. [Обработчик публикации](../supabase/functions/publish-site/index.ts)

## Карта файлов и порядок изучения

| Шаг | Файл или каталог | Что проследить |
| --- | --- | --- |
| 1 | [docs/DSL.md](DSL.md), [dsl.ts](../src/document/dsl.ts) | Прочитать пример сайта, затем найти преобразование Markdown ↔ `DocumentJson`. |
| 2 | [schema](../src/document/schema), [validate.ts](../src/document/validate.ts) | Различить типы Zod, ошибки связей и предупреждения. |
| 3 | [generate-site/handler.ts](../supabase/functions/generate-site/handler.ts), [generation](../src/document/generation) | Проследить один валидный ответ, затем повреждённую секцию, ремонт, восстановление и журнал. |
| 4 | [App.tsx](../src/App.tsx), [EditorPane.tsx](../src/components/EditorPane.tsx), [useSites.ts](../src/hooks/useSites.ts) | Внести правку из формы, перейти в DSL, проследить обновление предпросмотра и сохранение. |
| 5 | [themes](../src/themes), [exportHtml.tsx](../src/lib/exportHtml.tsx), [publish-site](../supabase/functions/publish-site/index.ts) | Найти общий React-рендер, построение HTML и отправку пакета. |
| 6 | [tests](../tests), [DEMO.md](DEMO.md), [experiments](../experiments) | Воспроизвести результат офлайн и сравнить техническую валидность с полнотой фактов. |
