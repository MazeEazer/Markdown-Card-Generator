# Маршрут по коду перед защитой

Сквозной пример воспроизведён офлайн. Ответ GigaChat подставлен в `generateSite` через параметр `askGigaChat`. По тем же строкам проходит обычный запрос из браузера.

## 1. Описание и HTTP-запрос

Откройте `src/components/GenerateSiteDialog.tsx` и найдите `handleGenerate`. Его вызывает кнопка формы. Функция берёт введённый текст, обрезает пробелы по краям и передаёт объект в `generateSite` из `src/hooks/useGeneration.ts`.

```json
{
  "description": "Барбершоп «Борода» в Самаре. Мужская стрижка — 1500 ₽. Телефон +7 999 123-45-67.",
  "model": "GigaChat-3-Ultra"
}
```

В хуке `generateSite` включает индикатор, запускает таймер и передаёт данные и сигнал отмены в `requestGeneratedSite`. Она вызывает `callTatnetFunction` из `src/lib/tatnetFunctions.ts`. Этот вызов берёт JWT сессии из Supabase и отправляет указанный JSON методом `POST`. Сетевой таймаут браузера составляет 160 секунд.

## 2. Серверный вход

Откройте `supabase/functions/generate-site/index.ts`. `Deno.serve` получает `Request` и передаёт его в `handleGenerate` в соседнем `handler.ts`. Функция проверяет JWT, разбирает описание и модель, проверяет владельца при наличии `siteId` и считает лимит. При успехе она вызывает `generateSite` из `src/dsl/generation/generate.ts`, передавая описание, модель и функцию `askGigaChat`.

## 3. Промпт и обращение к модели

В `src/dsl/generation/generate.ts` найдите серверную `generateSite`. Она хранит текущий текст для модели в `userMessage`, начиная с описания бизнеса. До цикла она вызывает `buildSystemPrompt({ business })` из `prompt.ts`. Это начало системного сообщения в примере без выбранной ниши.

```text
Преобразуй описание бизнеса в данные русскоязычного сайта по JSON Schema.
```

Далее идут пять правил извлечения сведений, включая сохранение ограничений исходного описания. В конце `JSON Schema:` и схема, которую `getJsonSchema` строит из `documentSchema`. Пользовательское сообщение формируется прямо в `generateSite`.

```text
Описание бизнеса:
Барбершоп «Борода» в Самаре. Мужская стрижка — 1500 ₽. Телефон +7 999 123-45-67.
```

Откройте `askGigaChat` в `supabase/functions/_shared/gigachat.ts`. Её вызывает `generateSite` с моделью, системным и пользовательским сообщениями и оставшимся временем. `complete` получает OAuth-токен из `getToken` и отправляет оба сообщения в GigaChat с `temperature: 0.2` и `max_tokens: 4000`. Из HTTP-ответа она возвращает `ModelReply`. Ниже `text` записан как строка, как и в рабочем ответе.

```json
{
  "text": "{\"name\":\"Барбершоп «Борода»\",\"title\":\"Мужские стрижки\",\"city\":\"Самара\",\"phone\":\"+79991234567\",\"sections\":[{\"type\":\"services\",\"title\":\"Услуги\",\"items\":[{\"title\":\"Мужская стрижка\",\"price\":\"1500\"}]}]}",
  "finishReason": "stop"
}
```

## 4. DocumentJson, очистка и валидация

Вернитесь в `generate.ts` к строке `decodeModelJson(reply.text, description)`. Откройте `decode.ts`. Декодер убирает обёртку и разбирает JSON. `dropEmptyJsonFields` очищает значения `null` и пустые строки, а `dropLinksWithoutUrl` обрабатывает подписи с пустым URL. Затем `documentSchema.safeParse` проверяет документ. Успешный результат содержит `ok: true`, `document` и начальный список `fixedCodes`.

```json
{
  "name": "Барбершоп «Борода»",
  "title": "Мужские стрижки",
  "phone": "+79991234567",
  "city": "Самара",
  "sections": [
    {
      "type": "services",
      "title": "Услуги",
      "items": [{ "title": "Мужская стрижка", "price": "1500" }]
    }
  ]
}
```

Следующий вызов, `cleanDocument` в `cleanDocument.ts`, получает этот объект и исходное описание. Она изменяет объект на месте. В примере телефон становится `+7 999 123-45-67`, а `fixedCodes` получает `phone-format`. Подтверждённая цена остаётся строкой `"1500"`. Затем `validateGeneratedStructure` и `validateDocument` из `src/dsl/validate.ts` проверяют структуру после очистки и прикладные правила. Диагностика в этом примере пуста.

## 5. Markdown, журнал и HTTP-ответ

В `generate.ts` найдите `serialize(document)` и `checkRoundTrip(document, markdown)`. Обе функции определены в `src/dsl/serialize.ts`. Первая строит строку MD Card, вторая разбирает её обратно через `parseMarkdown` и проверяет результат.

```markdown
---
name: Барбершоп «Борода»
title: Мужские стрижки
phone: +7 999 123-45-67
city: Самара
---

## Услуги
:::services
title: Мужская стрижка
price: 1500
:::
```

Серверная `generateSite` возвращает Markdown, исход `valid`, системный промпт и одну попытку. В `handleGenerate` найдите `logRows` из `src/dsl/generation/journal.ts`. Она превращает попытку в строки `model` и `autofix`. В этом примере `is_final` стоит у строки `autofix`. Обработчик записывает строки и отвечает HTTP 200.

```json
{
  "runId": "11111111-1111-4111-8111-111111111111",
  "outcome": "valid",
  "markdown": "---\nname: Барбершоп «Борода»\ntitle: Мужские стрижки\nphone: +7 999 123-45-67\ncity: Самара\n---\n\n## Услуги\n:::services\ntitle: Мужская стрижка\nprice: 1500\n:::\n",
  "message": null,
  "attempts": 1
}
```

`runId` выше приведён для примера. Рабочий обработчик получает UUID от `crypto.randomUUID()`.

## 6. Создание сайта и CardData

Вернитесь к `GenerateSiteDialog.handleGenerate`. После ответа она передаёт Markdown в `createSite` из `src/hooks/useSites.ts`. Функция читает название из Markdown и создаёт строку в Supabase, после чего `onCreated` открывает редактор.

В `src/App.tsx` найдите `SiteEditor` и вызов `parseCardMarkdown`. Эта функция из `src/lib/parser.ts` передаёт Markdown в `parseMarkdown`, а полученный документ — в `toCardData` из `src/dsl/cardData.ts`. `toCardData` подставляет значения по умолчанию и подготавливает поля для темы.

```json
{
  "name": "Барбершоп «Борода»",
  "title": "Мужские стрижки",
  "phone": "+7 999 123-45-67",
  "city": "Самара",
  "theme": "auto",
  "accent": "auto",
  "links": [],
  "sections": [
    {
      "title": "Услуги",
      "content": "",
      "type": "services",
      "services": [{ "title": "Мужская стрижка", "price": "1500" }]
    }
  ]
}
```

Следующие вызовы — `resolveTheme` из `src/lib/themeEngine.ts` и `Site` из `src/themes/Site.tsx` через `PreviewPane`. `Site` выбирает компонент темы. Тема передаёт секцию `services` в `SectionBody`, который показывает услуги и цены. В реальном пилоте также была секция `amenities` с ключом `coffee`. `AmenitiesBlock` показывает его как «Напитки для гостей» и подставляет уточнение из `text`, если оно есть в документе.

## 7. Некорректный JSON и повтор

В том же примере подставьте в первую попытку такой `ModelReply.text`.

```json
{"sections":[]}
```

1. **`decodeModelJson` в `src/dsl/generation/decode.ts`.** Синтаксис JSON корректен. `documentSchema.safeParse` выдаёт `json-schema` для отсутствующего `name`. Функция возвращает `ok: false`, исходный фрагмент JSON и массив диагностик.
2. **`generateSite` в `src/dsl/generation/generate.ts`.** Записывает диагностику в первую попытку. `buildJsonRepairRequest` получает описание, фрагмент и диагностику. Он возвращает сообщение с описанием, предыдущим JSON, списком ошибок и просьбой вернуть исправленный объект. При достаточном времени следующая итерация вызывает `askGigaChat` с тем же системным промптом.
3. **`askGigaChat` в `supabase/functions/_shared/gigachat.ts`.** Если модель исправляет JSON, результат проходит шаги 4–6. Ответ содержит `attempts: 2`. В журнале остаются `model` первой попытки, затем `model` и `autofix` второй.
4. **Выход при повторной ошибке.** `generateSite` возвращает `invalid-json` и `markdown: null` после второй синтаксически или структурно неверной попытки. При обрыве с `finishReason: 'length'` итогом второго неверного ответа будет `length`. Если перед второй попыткой осталось меньше 20 секунд, результатом будет `deadline`.

Отдельная ветка начинается при HTTP 429 у провайдера. `askGigaChat` ждёт 2 и 4 секунды в рамках одного обращения. Если итог запуска — занятость и модель запрос не приняла, `handleGenerate` отвечает HTTP 503 с кодом `busy`. Тогда `requestGeneratedSite` ждёт 10 секунд и повторяет HTTP-запрос с исходным описанием.

## 8. Тот же сайт после создания

- **Редактирование.** Цена меняется в `PriceInput`. `SectionFields.save` в `AddBlockDialog.tsx` собирает и проверяет поля секции. `trimFields` убирает пробелы по краям и пропускает пустые поля в секциях и шапке. `EditorPane.saveSection` передаёт изменённый документ в `SiteEditor.changeDocument`. Его вход — `DocumentJson`, результат `serializeChecked` — новый Markdown в состоянии редактора.
- **Сохранение.** `SiteEditor.handleSave` передаёт в `useSites.saveSite` ID, Markdown и тему. Новый текст и название сохраняются в одной строке Supabase. Обновлённая строка меняет данные списка сайтов.
- **Экспорт и публикация.** `SiteEditor.handleExportHtml` вызывает `exportHtml(CardData, ResolvedTheme)` и скачивает HTML. `handlePublish` отправляет тот же экспорт через `publishSite` в `src/lib/tatnetFunctions.ts`. Обработчик `supabase/functions/publish-site/index.ts` проверяет владельца, вызывает `deployStaticSite`, записывает адрес и возвращает `{ url }`. `deployStaticSite` находит или создаёт приложение, отправляет архив от `packIndexHtml` и ждёт активной сборки.

Подробная карта файлов и проверки на каждой границе описаны в [архитектуре](ARCHITECTURE.md).
