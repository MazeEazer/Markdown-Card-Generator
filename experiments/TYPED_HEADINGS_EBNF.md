# Формальная грамматика типизированных заголовков

**Статус:** грамматика прототипа `src/document/typedDsl.ts`. Не подключена к рабочему приложению. Сети нет, деплоя нет.

Нотация — EBNF: `=` определение, `;` конец правила, `{ … }` повторение, `[ … ]` необязательная часть, `|` выбор. Терминалы в кавычках. `SP` — один или несколько пробелов, `EOL` — LF или CRLF, `EOF` — конец файла. `blank-line` — строка, состоящая только из пробелов и `EOL` (в каноническом виде — пустая строка).

## 1. Документ и шапка

```ebnf
document        = header, { blank-line }, { section } ;

header          = h1, [ blank-line, description ], [ blank-line, header-list ] ;
h1              = atx-heading(1) ;
description     = paragraph ;
header-list     = list-item, { list-item } ;
list-item       = "-", SP, ( header-property | link ), EOL ;

header-property = header-key, ":", [ SP, header-value ] ;
header-value    = { any-character-except-EOL } ;

header-key      = "theme" | "accent" | "business" | "currency" | "avatar"
                | "location" | "phone" | "city" | "address"
                | contact-key | "contacts.", contact-key | "primary" ;
contact-key     = "telegram" | "whatsapp" | "vk" | "max"
                | "instagram" | "email" | "website" ;

link            = "[", inline, "](", url, [ SP, '"', icon, '"' ], ")" ;
icon            = ascii-letter, { ascii-letter | "-" } ;
```

`atx-heading(n)` — заголовок CommonMark глубины `n`: `n` символов `#`, `SP`, встроенное содержимое, `EOL`. `paragraph`, `inline`, `block`, `url` — правила CommonMark/GFM; они не переопределяются.

Семантические ограничения шапки:

1. Документ начинается с H1. Первый абзац после H1 — `title`. Другие абзацы до первой секции запрещены.
2. Список шапки — один. В нём допустимы только перечисленные ключи и Markdown-ссылки. Неизвестный ключ — диагностика.
3. `contacts.` — плоский префикс, не YAML-объект. `primary` — краткий синоним `contacts.primary`.
4. Значения обрезаются по краям. Значимые ведущие и замыкающие пробелы не выражаются; перенос строки допустим только в `title` как мягкий перенос абзаца.
5. `location` читается и сохраняется для старых записей; новый промпт его не создаёт.

## 2. Секции

```ebnf
section         = section-head, section-body ;
section-head    = atx-heading(2) ;
section-body    = { block }, until-next-section-head-or-EOF ;

text-section      = section-head("text"),      { block } ;
table-section     = section-head("table"),     [ table ] ;
services-section  = section-head("services"),  [ service-table | { service-item } ] ;
cards-section     = section-head("cards"),     { card-item } ;
accordion-section = section-head("accordion"), { accordion-item } ;
code-section      = section-head("code"),      [ fenced-code ] ;
hours-section     = section-head("hours"),     [ unordered-list ] ;
reviews-section   = section-head("reviews"),   { review-item } ;
amenities-section = section-head("amenities"), [ unordered-list ] ;
map-section       = section-head("map"),       [ address-list ] ;
contacts-section  = section-head("contacts"),  [ contact-list ] ;

section-head(type) = "##", SP, type, ":", [ SP, section-title ], EOL ;
section-title      = { any-character-except-EOL } ;
type               = "text" | "table" | "services" | "cards" | "accordion"
                   | "code" | "hours" | "reviews" | "amenities"
                   | "map" | "contacts" ;
```

Правило границы: `section-body` заканчивается перед ближайшим H2, текст которого имеет вид `type ":"`, где `type` — известный тип. H2 с другим текстом остаётся обычным блоком текущей секции. Поэтому `text` может содержать собственные H2 и H3. Тип сравнивается без учёта регистра, каноническая форма — строчные латинские буквы.

## 3. Общие блоки

```ebnf
block           = paragraph | atx-heading(2..6) | unordered-list
                | ordered-list | table | fenced-code | blockquote
                | thematic-break | html-block ;

unordered-list  = list-item, { list-item } ;
ordered-list    = ordered-marker, SP, list-item-body, EOL, { … } ;
list-item       = "-", SP, list-item-body, EOL, { continuation } ;
table           = table-row, table-delimiter-row, { table-row } ;
table-row       = "|", cell, { "|", cell }, "|", EOL ;
cell            = { escaped-pipe | any-character-except-"|"-or-EOL } ;
escaped-pipe    = "\\", "|" ;
fenced-code     = fence-open, EOL, { code-line, EOL }, fence-close, EOL ;
fence-open      = [ up-to-3-spaces ], fence, [ info-string ] ;
fence-close     = [ up-to-3-spaces ], fence ;
fence           = "```", { "`" } | "~~~", { "~" } ;
```

## 4. Тела секций

### 4.1. Таблицы и услуги

```ebnf
service-table   = table ;
service-item    = atx-heading(3), [ service-props ], { block } ;
service-props   = list-item, { list-item } ;
service-property= ( "price" | "duration" | "description" ), ":", [ SP ], value, EOL ;
```

Таблица услуг:

```ebnf
service-column  = "Название" | "Цена" | "Длительность" | "Описание" ;
```

`Название` обязательно, остальные столбцы необязательны. Повторный или неизвестный столбец — ошибка. Ширина строки равна числу столбцов, название не пустое.

Полная H3-форма выбирается, когда таблица не возвращает те же значения: многострочное описание, `|` в значении, пустые необязательные поля. Для `service-item` ведущий список сразу после H3 (без пустой строки) — свойства; после пустой строки список уже входит в описание.

### 4.2. Карточки, вопросы и отзывы

```ebnf
card-item       = atx-heading(3), [ card-props ], { block } ;
card-props      = list-item, { list-item } ;
card-property   = ( "icon" | "url" | "link" | "tags" ), ":", [ SP ], value, EOL ;

accordion-item  = atx-heading(3), { block } ;

review-item     = atx-heading(3), [ review-props ], { block } ;
review-props    = list-item, { list-item } ;
review-property = ( "author" | "rating" | "date" ), ":", [ SP ], value, EOL ;
```

H3 — граница элемента. Внутри элемента для подзаголовков используются H4 и глубже. `cards.link` — устаревший синоним `url`, нормализуется при разборе. Если H3 отзыва буквально равен `Отзыв`, автор не задан; автор с таким именем задаётся свойством `author`.

### 4.3. Часы, удобства, карта, контакты

```ebnf
hours-list      = unordered-list ;
amenities-list  = unordered-list ;
address-list    = "-", SP, "address", ":", [ SP ], address-value, EOL ;

contact-list    = list-item, { list-item } ;
contact-item    = "-", SP, ( contact-property | link ), EOL ;
contact-property= contact-label, ":", [ SP ], value, EOL ;
contact-label   = "Телефон" | "Город" | "Адрес" | "Основной" | … ;
```

`hours` — один маркированный список, один пункт — одна строка без переносов и вложенности. `amenities` — один список; подпись сопоставляется с ключом схемы, необязательное уточнение отделяется `" — "`. `map` — необязательное поле `address`. `contacts` — входной синоним полей шапки; после сохранения тело пустое, данные живут в шапке.

### 4.4. Код

```ebnf
code-section    = section-head("code"), EOL, fenced-code ;
```

Ограда закрыта; `info-string` содержит только язык. Внешняя ограда длиннее любой последовательности обратных кавычек внутри кода.

## 5. Контекстно-зависимые ограничения

Их нельзя выразить чистой EBNF без атрибутов; парсер проверяет их отдельно:

1. Граница секции — только известный `type` в H2. Неизвестный `## type:` остаётся содержимым `text`, а не ошибкой.
2. H3 — граница элемента только внутри `cards`, `accordion`, `reviews`, `services` в H3-форме.
3. Ведущий список элемента — свойства, только если он начинается на следующей строке после H3, все его пункты имеют известные ключи, и до него нет пустой строки.
4. `text` сохраняет исходный Markdown по смещениям, включая H2/H3, списки, цитаты и таблицы, чтобы не пересериализовывать содержимое.
5. `table` допускает ячейки только в одну строку. Если после таблицы есть обычный текст, он становится отдельной секцией `text` с заголовком «Дополнительно».
6. Контакты из секции поднимаются в шапку. Если поле задано и в шапке, и в секции с разными значениями — диагностика.
7. Неизвестное удобство — семантическая ошибка. В новом формате его нужно либо исправить точечным ремонтом, либо сохранить тело как `text`; грамматика не превращает незнакомую подпись в известный ключ.
8. Каноническая сериализация: LF, одна пустая строка между блоками, без хвостовых пробелов, фиксированный порядок полей шапки, секции в порядке модели.

## 6. Минимальный и полный примеры

```markdown
# Кофейня «Зерно»

Спешелти-кофейня.

- city: Краснодар
- address: ул. Красная, 120
- contacts.telegram: zerno_example
- primary: telegram

## services: Меню

| Название | Цена |
| --- | --- |
| Капучино | 190 ₽ |

## amenities: Удобства

- Wi-Fi

## hours: Расписание

- пн–пт: 08:00–21:00

## contacts: Контакты
```

Полная форма услуг:

```markdown
## services: Услуги

### Настройка тормозов
- price: от 500
- duration: 30 мин

Проверка, регулировка и тестовый выезд.
Второй абзац описания.
```

## 7. Сводка сложности и делегирование Markdown

Разделы 3–4 выше намеренно выписаны полностью, чтобы грамматика читалась автономно. Для сравнения с текущим DSL её нужно привести к той же степени делегирования: CommonMark/GFM-блоки (`paragraph`, `block`, `table`, `unordered-list`, `fenced-code`, `atx-heading(n)`, `inline`, `link`, `url`) считаются внешними терминалами, как в [DSL.md](../docs/DSL.md). Тогда собственная грамматика оболочки выглядит так:

```ebnf
document        = header, { section } ;
header          = atx(1), [ paragraph ], [ item-list ] ;

item-list       = item, { item } ;
item            = "-", SP, ( property | link ) ;
property        = ( header-key | body-key ), ":", [ SP, value ] ;
header-key      = "theme" | "accent" | "business" | "currency" | "avatar"
                | "location" | "phone" | "city" | "address"
                | "contacts." , contact-key | "primary" ;
contact-key     = "telegram" | "whatsapp" | "vk" | "max"
                | "instagram" | "email" | "website" ;
body-key        = "price" | "duration" | "description" | "icon" | "url"
                | "tags" | "author" | "rating" | "date" | "address" ;

section         = text-sec | table-sec | services-sec | cards-sec
                | accordion-sec | code-sec | hours-sec | reviews-sec
                | amenities-sec | map-sec | contacts-sec ;
text-sec        = head("text"),      { block } ;
table-sec       = head("table"),     [ table ] ;
services-sec    = head("services"),  [ table | { service-item } ] ;
service-item    = atx(3), [ item-list ], { block } ;
cards-sec       = head("cards"),     { card-item } ;
card-item       = atx(3), [ item-list ], { block } ;
accordion-sec   = head("accordion"), { accordion-item } ;
accordion-item  = atx(3), { block } ;
code-sec        = head("code"),      [ fenced-code ] ;
hours-sec       = head("hours"),     [ unordered-list ] ;
reviews-sec     = head("reviews"),   { review-item } ;
review-item     = atx(3), [ item-list ], { block } ;
amenities-sec   = head("amenities"), [ unordered-list ] ;
map-sec         = head("map"),       [ address-item ] ;
contacts-sec    = head("contacts"),  [ item-list ] ;
address-item    = "-", SP, "address", ":", [ SP, value ] ;
head(t)         = atx(2), SP, t, ":", [ SP, inline ] ;
```

| Показатель | Текущий DSL | Типизированные заголовки |
| --- | --- | --- |
| Правил EBNF в документе | 14 | 26 (оболочка) / 60 (полная запись с CommonMark) |
| Строк EBNF-блока | 32 | около 36 (оболочка) / около 130 (полная запись) |
| Внешние грамматики | CommonMark, GFM, YAML, `remark-directive` | CommonMark, GFM |
| Закрывающие маркеры | обязательны | нет |
| Тип секции | `:::kind` + YAML или краткая форма | `## type: Заголовок` |
| Тело секции | YAML или краткая форма | обычный Markdown |
| Схема полей | Zod | Zod (та же) |

**Как читать таблицу.** Собственных правил у нового формата больше (26 против 14): одиннадцать форм тела и списки свойств вместо одной директивы с YAML. Зато исчезают YAML, `remark-directive`, закрывающие ограды и отдельная краткая/полная форма. Полная запись (около 60 правил) включает пересказ стандартных блоков Markdown и не является добавочной сложностью формата. Итоговая сложность реализации измеряется не числом строк EBNF, а объёмом кода: см. раздел 14 в [TYPED_HEADINGS_DSL.md](TYPED_HEADINGS_DSL.md).
