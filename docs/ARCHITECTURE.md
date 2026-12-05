# Архитектура MD Card

MD Card создаёт и редактирует сайты-визитки. Браузер показывает редактор и предпросмотр, Supabase хранит документы и выдаёт JWT, а две Deno-функции в TatNet вызывают GigaChat и публикуют экспортированный HTML. Клиентские операции с сайтами выполняются от имени пользователя с PostgreSQL RLS.

## Файлы

```text
src/
├── App.tsx                         Вход в приложение, маршруты и SiteEditor
├── components/
│   ├── GenerateSiteDialog.tsx      Описание → генерация → создание сайта
│   ├── PlaygroundPage.tsx          Та же генерация, варианты и журнал эксперимента
│   ├── EditorPane.tsx              Форма шапки и изменение разделов
│   └── AddBlockDialog.tsx          Форма полей раздела по Zod-схеме
├── contexts/AuthContext.tsx        Сессия, вход, регистрация и выход
├── hooks/
│   ├── useGeneration.ts            Один запрос, очередь, таймер и отмена
│   └── useSites.ts                 Чтение, создание, сохранение и удаление сайтов
├── lib/
│   ├── tatnetFunctions.ts          HTTP с JWT, разбор ответа публикации
│   ├── parser.ts                   Результат разбора для интерфейса
│   └── exportHtml.tsx              Статический HTML, стили и метаданные
├── dsl/
│   ├── schema/                     Zod-схемы шапки и всех типов секций
│   ├── domain/                     Контакты, время, цены, оценки, цвета и карты
│   ├── generation/
│   │   ├── generate.ts             Основной цикл генерации и исправления
│   │   ├── prompt.ts               Инструкции модели и JSON Schema из Zod
│   │   ├── decode.ts               Разбор JSON, проверка схемы и запрос исправления
│   │   ├── cleanDocument.ts        Очистка документа по исходному описанию
│   │   ├── groundContacts.ts       Контакты, адреса, города и валюта
│   │   ├── groundFacts.ts          Числа, расписание, отзывы, удобства и условия
│   │   ├── privateAddress.ts       Удаление непубличного адреса из документа
│   │   └── journal.ts              Строки эксперимента и подсчёт диагностик
│   ├── parser.ts                   Markdown → DocumentJson
│   ├── validate.ts                 Диагностика структуры и прикладных правил
│   ├── serialize.ts                DocumentJson → Markdown и проверка обратимости
│   └── cardData.ts                 DocumentJson → данные для тем
└── themes/                         Site, четыре темы и общие блоки
supabase/
├── functions/
│   ├── generate-site/
│   │   ├── index.ts                Deno.serve, операции Supabase, доступ к GigaChat
│   │   └── handler.ts              JWT → вход → владелец → лимит → результат
│   ├── _shared/gigachat.ts         OAuth, TLS, HTTP и ответы 429 GigaChat
│   └── publish-site/index.ts       Проверка владельца, загрузка HTML и запись URL
└── migrations/                     Таблицы, RLS и права на журнал
```

## Три представления сайта

| Представление | Где используется | Пример |
|---|---|---|
| `DocumentJson` | Типизированная модель шапки и 11 типов секций. Модель формирует JSON по схеме, редактор изменяет этот объект. | `{ type: 'services', title: 'Услуги', items: [{ title: 'Стрижка', price: '1500' }] }` |
| Markdown MD Card | Строка в `sites.markdown`, которую можно скопировать и снова открыть. YAML-шапка хранит общие поля, блоки `:::` хранят структурированные секции. | `:::services`, внутри строки `title: Стрижка` и `price: 1500` |
| `CardData` | Данные для темы, предпросмотра, экспорта и метаданных. `toCardData` преобразует часы, оценки и теги в удобные для отображения поля. | `{ type: 'services', title: 'Услуги', content: '', services: [{ title: 'Стрижка', price: '1500' }] }` |

## Маршрут генерации

| Шаг | Файл | Функция | Вход | Выход | Следующий вызов |
|---|---|---|---|---|---|
| 1 | `src/components/GenerateSiteDialog.tsx` | `handleGenerate` | Текст формы | Объект `{ description, model }` | `useGeneration.generateSite` |
| 2 | `src/hooks/useGeneration.ts` | `generateSite` → `requestGeneratedSite` | Описание, модель, опциональная ниша | Запрос с `AbortSignal` | `callTatnetFunction` |
| 3 | `src/lib/tatnetFunctions.ts` | `callTatnetFunction` | URL, объект, сигнал | `POST` с JWT | `fetch`, затем `Deno.serve` |
| 4 | `supabase/functions/generate-site/index.ts` | Обработчик `Deno.serve` | `Request` | Передача запроса и операций внешних сервисов | `handleGenerate` |
| 5 | `supabase/functions/generate-site/handler.ts` | `handleGenerate` | JWT и JSON запроса | Проверенный пользователь, входные данные и остаток лимита | `generateSite` |
| 6 | `src/dsl/generation/generate.ts`, `prompt.ts` | `generateSite` → `buildSystemPrompt` | Описание, модель, опциональная ниша | Системный промпт и сообщение с описанием | `askGigaChat` |
| 7 | `supabase/functions/_shared/gigachat.ts` | `askGigaChat` → `complete` | Модель, два сообщения, время ожидания | `ModelReply` с текстом и данными эксперимента | Возврат в `generateSite` |
| 8 | `src/dsl/generation/decode.ts` | `decodeModelJson` | Текст модели и описание | `DocumentJson` или диагностика JSON | `cleanDocument` либо `buildJsonRepairRequest` |
| 9 | `src/dsl/generation/cleanDocument.ts` | `cleanDocument` | Документ, описание, список исправлений | Очищенный документ и коды исправлений | `validateGeneratedStructure`, `validateDocument` |
| 10 | `src/dsl/validate.ts`, `serialize.ts` | `validateGeneratedStructure` → `validateDocument` → `serialize` → `checkRoundTrip` | Очищенный документ | Диагностика, Markdown и подтверждение обратимости | Возврат результата в `handleGenerate` |
| 11 | `src/dsl/generation/journal.ts`, `supabase/functions/generate-site/handler.ts` | `logRows` → `services.insertLogs` → `outcomeMessage` | Результат и сведения о запуске | Строки `generation_logs` и HTTP JSON | Возврат в `requestGeneratedSite` |
| 12 | `src/components/GenerateSiteDialog.tsx`, `src/hooks/useSites.ts` | `handleGenerate` → `createSite` | Markdown из HTTP-ответа | Строка `sites` с названием из шапки | `onCreated` открывает редактор |

`PlaygroundPage.handleGenerate` использует шаги 2–11. Он загружает собственные строки журнала по `runId`, показывает результат и создаёт сайт по отдельной кнопке.

## Как работают повторы

1. **Исправление JSON.** `generateSite` получает ответ GigaChat, вызывает `decodeModelJson` и при синтаксической или структурной ошибке на первой попытке строит `buildJsonRepairRequest`. Он отправляет исходное описание, предыдущий ответ и максимум 15 диагностик с тем же системным промптом. Бюджет цикла составляет 120 секунд, одного обращения — до 90 секунд. Для начала второй попытки требуется минимум 20 секунд. Всего возможно две попытки обработки ответа.
2. **Занятость у провайдера.** `askGigaChat` при HTTP 429 использует существующие паузы 2 и 4 секунды в пределах бюджета обращения. Когда ни один запрос запуска не дошёл до модели и итогом стала занятость, обработчик отвечает `503 { error, code: 'busy' }`.
3. **Очередь браузера.** `requestGeneratedSite` после `busy` повторяет весь HTTP-запрос через 10 секунд. Новый запрос можно начать в пределах двух минут от первого. `AbortController` прерывает запрос или паузу в браузере. Начатый серверный вызов может завершиться и попасть в журнал.

Суточный лимит по умолчанию составляет 20 уникальных `run_id` за последние 24 часа с `reached_model = true`. Ошибка лимита возвращается как `429` с `code: 'limit'`. Сервисный ключ Supabase считает запуски и пишет журнал. Вход и проверка владельца работают с JWT пользователя.

## Где проверяются данные

- Системный промпт требует выбирать ключи перечислений из JSON Schema и сохранять сведения без подходящего поля в тексте. Для цен сохраняются нижние границы и диапазоны.
- `decodeModelJson` разбирает JSON, вызывает `dropEmptyJsonFields` и `dropLinksWithoutUrl`, затем проверяет Zod-схему модели. `cleanDocument` сверяет факты с описанием, заполняет подтверждённый город и удаляет пустые блоки. После этих изменений `validateGeneratedStructure` повторно проверяет схему, а `validateDocument` выдаёт прикладную диагностику.
- `serialize` строит DSL. `checkRoundTrip` разбирает его обратно и сверяет каноническую строку, типы и заголовки секций, размеры таблиц. Ошибка обратимости даёт `invalid-dsl`.
- `parseMarkdown` читает сохранённые документы с учётом прежних вариантов DSL. `SectionFields.save` собирает поля по типу секции и проверяет их Zod перед применением. `validateDocument` показывает предупреждения редактора.
- `logRows` рассчитывает счётчики эксперимента из диагностик и создаёт строки `model` и `autofix`. Последняя строка запуска получает `is_final = true`. Таблица хранит исходный ответ и описание для экспериментов, чтение ограничено строками владельца. Защита приватного адреса применяется к документу сайта.

## Редактор, сохранение и публикация

- **Редактирование.** `EditorPane` и `AddBlockDialog` очищают значения общим `trimFields`, проверяют поля и передают изменённый `DocumentJson` в `SiteEditor.changeDocument`. `serializeChecked` формирует Markdown и проверяет обратимость перед записью в состояние редактора.
- **Отображение.** `SiteEditor` вызывает `parseCardMarkdown`. Тот последовательно вызывает `parseMarkdown` и `toCardData`. `resolveTheme` подбирает тему и цвета. `PreviewPane` показывает `Site`, который выбирает нужную тему и общий рендер секций. У сохранённого ключа `coffee` подпись «Напитки для гостей». Она используется и в метаданных HTML. Прежняя подсказка ключа для модели хранится в `promptLabel`.
- **Сохранение.** `useSites.createSite(markdown)` и `useSites.saveSite(id, markdown, theme)` читают название из шапки. Создание пишет строку владельца вместе с Markdown, сохранение обновляет название, Markdown и тему в одном запросе с фильтром пользователя и RLS.
- **Экспорт.** `SiteEditor.handleExportHtml` вызывает `exportHtml`, который рендерит `Site` в статическую строку, добавляет стили и метаданные и возвращает HTML с именем файла.
- **Публикация.** `SiteEditor.handlePublish` экспортирует HTML и вызывает `publishSite`, затем `callTatnetFunction`. `publish-site/index.ts` проверяет JWT и владельца, затем `deployStaticSite` переиспользует TatNet App с именем от ID сайта или создаёт его, загружает gzip с `index.html`, подготовленный `packIndexHtml`, и ждёт активной сборки. Обработчик сохраняет `public_url`.

## Порядок изучения перед защитой

1. `src/components/GenerateSiteDialog.tsx`
2. `src/hooks/useGeneration.ts`
3. `supabase/functions/generate-site/handler.ts`
4. `src/dsl/generation/generate.ts`
5. `supabase/functions/_shared/gigachat.ts`
6. `src/dsl/generation/prompt.ts`
7. `src/dsl/generation/decode.ts`
8. `src/dsl/generation/cleanDocument.ts`
9. `src/dsl/serialize.ts`
10. `src/hooks/useSites.ts`

Для практического разбора с реальными структурами на каждом шаге см. [маршрут по коду](CODE_WALKTHROUGH.md).
