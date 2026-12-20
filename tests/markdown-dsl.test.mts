import assert from 'node:assert/strict'
import { test } from 'node:test'
import { parseDsl, serializeDsl, serializeSection } from '../src/document/dsl.ts'
import type { DocumentJson } from '../src/document/schema/document.ts'
import { convertStoredDsl } from '../scripts/legacy/siteDsl.ts'
import { validateDocument } from '../src/document/validate.ts'

const header = ':::header\n# Мастерская\n:::\n\n'

test('DSL сохраняет все 11 типов, порядок, опциональные поля и текст без нормализации', () => {
  const sample: DocumentJson = {
    name: 'Ремонт: #1',
    title: 'Две\nстроки',
    theme: 'noir',
    accent: '#112233',
    avatar: 'https://example.org/photo.png',
    links: [{ label: '[Ссылка] "Веб"', url: 'https://example.org/?x=1&y=2', icon: 'link' }],
    sections: [
      { type: 'text', title: 'Кавычки " и \\', content: '\n# Заголовок\n\n- [ссылка](https://example.org)\n\n> Цитата\n\n```md\n::::\n:::text\n```\n\n| A | B |\n| - | - |\n| 1 | 2 |\n' },
      { type: 'table', title: 'Цены', headers: ['Работа | деталь', 'Цена'], rows: [['A \\ B', '1500'], ['', '']] },
      { type: 'cards', title: 'Проекты', items: [{ title: 'Сайт', icon: 'link', url: 'https://example.org', tags: 'A, B', description: 'Строка\n  с отступом' }] },
      { type: 'accordion', title: 'FAQ', items: [{ title: 'Когда?', content: '**В субботу**.\n\n- Деталь' }] },
      { type: 'code', title: 'Код', lang: 'js', code: '  const literal = "```";\r\n\n' },
      { type: 'services', title: 'Услуги', items: [{ title: 'Настройка', price: 'от 1500', duration: '60 мин', description: 'Первая\n\nВторая\n' }] },
      { type: 'hours', title: 'Часы работы', lines: ['пн–пт: 09:00–18:00'] },
      { type: 'reviews', title: 'Отзывы', items: [{ text: 'Отзыв:\n«Отлично»', author: 'Анна', rating: '5', date: '2026-10-10' }] },
      { type: 'amenities', title: 'Удобства', items: [{ key: 'wifi', text: 'Для гостей' }] },
      { type: 'map', title: 'Карта', address: 'ул. Мира, 15' },
      { type: 'contacts', title: '', phone: '+79991234567', email: 'site@example.org', telegram: 'repair',
        whatsapp: '+79991234567', vk: 'repair', max: 'https://max.ru/u/repair', instagram: 'repair', website: 'https://example.org' },
    ],
  }
  const source = serializeDsl(sample)
  const parsed = parseDsl(source)
  assert.deepEqual(parsed.document, sample)
  assert.equal(parsed.parts.length, 12)
  assert.deepEqual(parseDsl(serializeDsl(parsed.document)).document, sample)
  const nativeText = { name: 'Тест', sections: [{ type: 'text', title: 'О нас', content: sample.sections[0].type === 'text' ? sample.sections[0].content : '' }] } as const
  const nativeSource = serializeDsl({ ...nativeText, sections: [...nativeText.sections] })
  assert.match(nativeSource, /:::::text\[О нас\]/)
  assert.deepEqual(parseDsl(nativeSource).document, nativeText)
})

test('секции читают GFM-таблицу, обычную ограду кода и многострочный отзыв', () => {
  const source = header + [
    ':::table[Цены]\n| Работа | Цена |\n| --- | --- |\n| А \\| Б | 500 |\n:::',
    '::::code[Пример]\n````js\nconst s = "```";\n:::\n````\n::::',
    ':::reviews[Отзывы]\n::review{author="Анна"}\n> первая\n> вторая\n:::',
  ].join('\n\n')
  const { document } = parseDsl(source.replaceAll('\n', '\r\n'))
  assert.deepEqual(document.sections, [
    { type: 'table', title: 'Цены', headers: ['Работа', 'Цена'], rows: [['А | Б', '500']] },
    { type: 'code', title: 'Пример', lang: 'js', code: 'const s = "```";\r\n:::' },
    { type: 'reviews', title: 'Отзывы', items: [{ author: 'Анна', text: 'первая\r\nвторая' }] },
  ])
})

test('парсер сообщает о незакрытой шапке, секциях и коде, повторных полях и неизвестных типах', () => {
  for (const [source, error] of [
    [':::header\n# Мастерская', /закрывающую/],
    [header + ':::contacts[A]{phone="A" phone="B"}\n:::', /Повторный атрибут/],
    [header + ':::contacts[A]', /закрывающую строк/],
    [header + ':::text[A]\nАбзац\n\n:::contacts[Б]\n:::', /Закройте предыдущую/],
    [header + ':::map[A]{address="A" address="B"}\n:::', /Повторный атрибут/],
    [header + ':::other[A]\n:::', /Неизвестный тип/],
    [header + ':::map[A]{type="contacts"}\n:::', /Неизвестный атрибут/],
    [header + ':::code[A]\n```js\nlet x = 1;\n:::', /Закройте ограду/],
    [header + ':::table[A]\n| A | B |\n:::', /тело секции table/],
    [header + '::::accordion[FAQ]\n:::review\nТекст\n:::\n::::', /Ожидается однострочная директива ::question|Закройте предыдущую/],
    [header + ':::amenities[A]\n- :amenity[parking]{text="a" text="b"}\n:::', /Повторный атрибут/],
  ] as const) assert.throws(() => parseDsl(source), error, source)

  const invalidTable = header + ':::table[A]\n| A | B |\n| --- | --- |\n| C |\n:::'
  assert(validateDocument(parseDsl(invalidTable).document).some(({ code, severity }) =>
    code === 'table-width' && severity === 'error'))
})

test('шапка, таблица услуг, список часов и атрибут карты используют обычный Markdown', () => {
  const source = `:::header{theme="noir" accent="#a78bfa"}
# Мастерская

Ремонт велосипедов

- [Мастерская](https://example.org)
:::

:::text[О нас]
- [Ссылка](https://example.org)
:::

:::services[Услуги]
| Название | Цена | Длительность |
| --- | --- | --- |
| А \\| Б | 1500 | |
:::

:::hours[Расписание]
- Пн–Пт: 10:00–20:00
:::

:::map[Карта]{address="Ленина, 10 &amp; двор"}
:::

:::contacts[Контакты]{phone="+7 999 123-45-67"}
:::
`
  const { document } = parseDsl(source)
  assert.deepEqual(document, {
    name: 'Мастерская', title: 'Ремонт велосипедов', links: [{ label: 'Мастерская', url: 'https://example.org' }], theme: 'noir', accent: '#a78bfa',
    sections: [
      { type: 'text', title: 'О нас', content: '- [Ссылка](https://example.org)' },
      { type: 'services', title: 'Услуги', items: [{ title: 'А | Б', price: '1500' }] },
      { type: 'hours', title: 'Расписание', lines: ['Пн–Пт: 10:00–20:00'] },
      { type: 'map', title: 'Карта', address: 'Ленина, 10 & двор' },
      { type: 'contacts', title: 'Контакты', phone: '+7 999 123-45-67' },
    ],
  })
  assert.deepEqual(parseDsl(serializeDsl(document)).document, document)
})

test('атрибуты, столбцы и вложенность проверяются без пропуска данных', () => {
  for (const [source, error] of [
    [':::header{theme="glass" theme="noir"}\n# A\n:::', /Повторный атрибут/],
    [':::header{wrong="noir"}\n# A\n:::', /Неизвестный атрибут/],
    [header + ':::unknown[A]\n:::', /Неизвестный тип/],
    [header + ':::text[A]{foo="x"}\nB\n:::', /Неизвестный атрибут/],
    [header + ':::text[A]{foo="x}\nB\n:::', /директива секции/],
    [header + ':::text[A]\nB\n\n:::contacts[C]\n:::', /Закройте предыдущую/],
    [header + ':::services[A]\n| Название | Цена | Цена |\n|---|---|---|\n| A | 1 | 2 |\n:::', /столбцы/],
    [header + ':::contacts[A]\n[Telegram](https://t.me/x)\n:::', /тело секции/],
    [header + ':::hours[A]\n- Утро\n  - вложение\n:::', /один абзац на пункт/],
  ] as const) assert.throws(() => parseDsl(source), error, source)
})

test('конвертер сохраняет модель документа с прежней шапкой и текст секции', () => {
  const section = ':::text\ntitle: История\n\nТекст.\n:::'
  const source = '---\nname: Мастерская\n---\n\n' + section
  const migrated = convertStoredDsl({ dsl: source, document: { name: 'Устаревший JSON', sections: [] }, markdown: null })
  assert.equal(migrated, header + ':::text[История]\nТекст.\n:::\n')
  assert.equal(parseDsl(migrated!).document.name, 'Мастерская')
  assert.equal(convertStoredDsl({ dsl: migrated, document: null, markdown: null }), migrated)
  assert.throws(() => convertStoredDsl({ dsl: '---\nname: [\n---', document: null, markdown: null }))
})

test('сериализатор выбирает таблицы, список часов и ограду кода без изменения полей', () => {
  const sections: DocumentJson['sections'] = [
    { type: 'services', title: 'Услуги', items: [{ title: 'Ремонт', price: 'от 500' }, { title: 'Осмотр', duration: '20 мин' }] },
    { type: 'table', title: 'Тарифы', headers: ['А | Б', 'Цена'], rows: [['Услуга', ''], ['Прокат', '500 ₽']] },
    { type: 'hours', title: 'Часы', lines: ['Пн–Пт: 10:00–20:00', 'Выходные: выходной'] },
    { type: 'code', title: 'Пример', lang: 'js', code: 'const x = "```";\n:::\n' },
  ]
  const source = serializeDsl({ name: 'Мастерская', sections })
  for (const section of sections) assert(source.includes(`${section.type}[${section.title}]`), source)
  assert.match(source, /\| Название \| Цена \| Длительность \|/)
  assert.match(source, /- Пн–Пт: 10:00–20:00/)
  assert.match(source, /````js/)
  assert.deepEqual(parseDsl(source).document.sections, sections)
})

test('сериализатор сохраняет пробелы, переносы, кавычки и пустые значения', () => {
  const sections: DocumentJson['sections'] = [
    { type: 'services', title: 'Описание', items: [{ title: 'Ремонт', description: 'Первая\nвторая' }] },
    { type: 'services', title: 'Пустая цена', items: [{ title: 'Ремонт', price: '' }] },
    { type: 'table', title: 'Тарифы', headers: ['А', 'Б'], rows: [['  Услуга  ', '500']] },
    { type: 'hours', title: 'Точное расписание', lines: ['Пн: выходной\nСб: выходной'] },
    { type: 'code', title: 'Код', lang: '', code: 'let x = 1;\r' },
    { type: 'cards', title: 'Два проекта', items: [{ title: 'Без описания' }, { title: 'Явно пустое', description: '' }] },
    { type: 'table', title: '', headers: [], rows: [[], [''], [':empty[]'], ['www.example.org', '«x»']] },
    { type: 'reviews', title: 'Пробелы', items: [{ text: '\n:::text[Т]\n\nx\r', author: '"Анна"\n' }] },
  ]
  for (const section of sections) {
    const source = serializeSection(section)
    assert.match(source, /^:{3,}[a-z]+\[/, source)
    assert.deepEqual(parseDsl(header + source).document.sections, [section])
  }
})

test('буквальные контакты и ссылки остаются строками при сериализации', () => {
  const title = ' [#] «x»: :amenity[] www.example.org, a@b.ru &amp; \t\r\n'
  const document = { name: title, title, links: [{ label: title, url: 'https://example.org/?a="x"&b=2' }], sections: [] }
  assert.deepEqual(parseDsl(serializeDsl(document)).document, document)
  const empty = { name: 'Профиль', title: '', links: [], sections: [] }
  assert.deepEqual(parseDsl(serializeDsl(empty)).document, { name: 'Профиль', sections: [] })
})

test('миграция читает старые GFM-ячейки прежним парсером даже при допустимой новой грамматике', () => {
  const dsl = header + ':::table[Цены]\n| Тариф |\n| --- |\n| 500 &amp; выше |\n:::'
  const converted = convertStoredDsl({ dsl, document: null, markdown: null, sourceFormat: 'yaml-dsl' })
  assert.deepEqual(parseDsl(converted!).document.sections, [
    { type: 'table', title: 'Цены', headers: ['Тариф'], rows: [['500 &amp; выше']] },
  ])
  assert.equal(convertStoredDsl({ dsl: converted, document: null, markdown: null }), converted)
})

test('цитаты отзывов сохраняют буквальные директивы и исходные строки', () => {
  const text = '\r\n::review{rating="5"}\r\n\n:::contacts[X]\n> буквальная цитата\n~~~\n  \t\r'
  const section = { type: 'reviews', title: 'Отзывы', items: [{ text, author: '«Анна»', date: 'май' }, { text: 'Хорошо', rating: '5' }] } as const
  assert.deepEqual(parseDsl(header + serializeSection({ ...section, items: [...section.items] })).document.sections, [section])
  assert.throws(() => parseDsl(header + ':::reviews[Отзывы]\n::review\n> Цитата.\nСтрока без знака.\n:::'), /каждую строку/)
})

test('миграция отзывов с отдельными оградами сохраняет модель и остальные блоки', () => {
  const old = '::::reviews[Отзывы]\n:::review{author="Анна" rating="5" date="в мае"}\nПервая строка.\n\nВторая строка.\n:::\n:::review\nСпасибо.\n:::\n::::'
  const text = ':::text[О нас]\nИсходный **текст**\n:::'
  const source = header + old + '\n\n' + text
  assert.throws(() => parseDsl(source))
  const converted = convertStoredDsl({ dsl: source, document: null, markdown: null })!
  assert.equal(parseDsl(converted).parts.at(-1), text)
  assert.deepEqual(parseDsl(converted).document.sections[0], { type: 'reviews', title: 'Отзывы', items: [
    { author: 'Анна', rating: '5', date: 'в мае', text: 'Первая строка.\n\nВторая строка.' },
    { text: 'Спасибо.' },
  ] })
})

test('плоские элементы сохраняют сложные URL, произвольный Markdown и пустые значения', () => {
  const title = ' [Соль] "Фото" & &#93;'
  const url = 'https://example.org/a(1)?x=[value]&n="витрина"#a'
  const text = '\r\n> цитата\n\n::card[]\n\n:::text[Т]\n\t  X\r'
  const sections: DocumentJson['sections'] = [
    { type: 'cards', title: 'Работы', items: [{ title, url, description: text, icon: 'link', tags: '' },
      { title: 'Без описания' }, { title: '', description: '' }, { title: 'https://example.org' }] },
    { type: 'accordion', title: 'Вопросы', items: [{ title: 'Когда?', content: text }] },
    { type: 'map', title: 'https://example.org', address: 'Помещение [A] {вход="с торца"}' },
  ]
  for (const section of [{}, { phone: '', telegram: 'studio' }, { phone: '+79991234567' }, { phone: '+79991234567', telegram: '' }]) {
    const model: DocumentJson = {
      name: 'Тест', sections: Object.keys(section).length ? [...sections, { type: 'contacts', title: '', ...section }] : sections,
    }
    assert.deepEqual(parseDsl(serializeDsl(model)).document, model)
  }
  assert.throws(() => parseDsl(header + ':::cards[Работы]\n::card[[https://example.org](https://example.org)]\n:::'), /название обычным текстом/)
  assert.throws(() => parseDsl(header + '::map[Казань]{address="Казань"}'), /директива секции/)
  assert.throws(() => parseDsl(header.replace('\n:::', '\n\n::channels{phone="X" email="x@example.org" empty="true"}\n:::')), /После названия ожидаются/)
})

test('конвертация старой шапки и вложенных элементов сохраняет фрагменты соседей при редактировании', () => {
  const text = ':::text[Условия]\nВход **по записи**.\n:::'
  const old = [
    ':::header{phone="+7 999 123-45-67"}\n# Мастерская\n\n::contacts\n:::',
    '::::cards[Работы]\n:::card[Панель]{url="https://example.org/a?q=1&amp;n=2" description=""}\n:::\n::::',
    '::::accordion[Вопросы]\n:::question[Когда?]\nСегодня.\n\nНапишите заранее.\n:::\n::::',
    ':::map[Адрес]{address="ул. Садовая, 12"}\n:::',
    ':::contacts[Связь]\n:::',
    text,
  ].join('\n\n')
  assert.throws(() => parseDsl(old))
  const converted = convertStoredDsl({ dsl: old, document: null, markdown: null })!
  const { parts, document } = parseDsl(converted)
  assert.deepEqual(document, {
    name: 'Мастерская',
    sections: [
      { type: 'cards', title: 'Работы', items: [{ title: 'Панель', url: 'https://example.org/a?q=1&n=2', description: '' }] },
      { type: 'accordion', title: 'Вопросы', items: [{ title: 'Когда?', content: 'Сегодня.\n\nНапишите заранее.' }] },
      { type: 'map', title: 'Адрес', address: 'ул. Садовая, 12' },
      { type: 'contacts', title: 'Связь', phone: '+7 999 123-45-67' },
      { type: 'text', title: 'Условия', content: 'Вход **по записи**.' },
    ],
  })
  assert.equal(parts.at(-1), text)
  const next = [...parts]
  next[1] = serializeSection({ type: 'cards', title: 'Другой проект', items: [{ title: 'Макет' }] })
  const edited = parseDsl(next.join('\n\n'))
  assert.deepEqual(edited.parts.filter((_, index) => index !== 1), parts.filter((_, index) => index !== 1))
  assert.deepEqual(edited.document.sections.slice(1), document.sections.slice(1))
  assert.equal(convertStoredDsl({ dsl: converted, document: null, markdown: null }), converted)
})

test('конвертация прежних плоских карточек и однострочных секций сохраняет URL и цитаты', () => {
  const old = header + [
    ':::cards[Проекты]\n::card[[Соль](https://example.org/a?q=1&n=2)]{tags="сборка"}\n> Панель.\n\n::card[Берег]\n> [Фото](https://example.org/b)\n:::',
    '::map[Как добраться]{address="ул. Мира, 10"}',
    '::contacts[Связаться]',
  ].join('\n\n')
  assert.throws(() => parseDsl(old))
  const converted = convertStoredDsl({ dsl: old, document: null, markdown: null })!
  assert.match(converted, /::card\[Соль\]\{url="https:\/\/example.org\/a\?q=1&#38;n=2" tags="сборка"\}/)
  assert.deepEqual(parseDsl(converted).document.sections, [
    { type: 'cards', title: 'Проекты', items: [{ title: 'Соль', url: 'https://example.org/a?q=1&n=2', tags: 'сборка', description: 'Панель.' },
      { title: 'Берег', description: '[Фото](https://example.org/b)' }] },
    { type: 'map', title: 'Как добраться', address: 'ул. Мира, 10' },
  ])
  assert.equal(convertStoredDsl({ dsl: converted, document: null, markdown: null }), converted)
})

test('переход v18 переносит обе разные точки, контакты и канонизирует пустую шапку', () => {
  const dsl = `:::header{city="Самара" address="ул. Мира, 10" currency="RUB" title=""}
# Мастерская

::links

::channels{phone="+7 999 123-45-67" telegram="workshop" primary="telegram"}
:::

:::map[Основная точка]
:::

:::map[Вторая точка]{address="ул. Садовая, 12"}
:::

:::contacts[Связаться]
:::
`
  assert.throws(() => parseDsl(dsl))
  const converted = convertStoredDsl({ dsl, document: null, markdown: null })!
  assert.deepEqual(parseDsl(converted).document, {
    name: 'Мастерская', sections: [
      { type: 'map', title: 'Основная точка', address: 'Самара, ул. Мира, 10' },
      { type: 'map', title: 'Вторая точка', address: 'Самара, ул. Садовая, 12' },
      { type: 'contacts', title: 'Связаться', phone: '+7 999 123-45-67', telegram: 'workshop' },
    ],
  })
  assert.equal(convertStoredDsl({ dsl: converted, document: null, markdown: null }), converted)
  const withoutMap = convertStoredDsl({ dsl: dsl.replace(/:::map[\s\S]*?(?=:::contacts)/, ''), document: null, markdown: null })!
  assert.deepEqual(parseDsl(withoutMap).document.sections[0], {
    type: 'text', title: 'Местоположение', content: 'Самара, ул. Мира, 10',
  })
})

test('рабочий DSL требует собственный адрес карты и заполненную секцию контактов', () => {
  assert.throws(() => parseDsl(header + ':::map[Адрес]\n:::'), /address/)
  assert.throws(() => parseDsl(header + ':::map[Адрес]{address=" "}\n:::'), /Укажите адрес/)
  assert.throws(() => parseDsl(header + ':::contacts[Контакты]\n:::'), /Укажите хотя бы один контакт/)
  assert.throws(() => parseDsl(header + ':::contacts[Контакты]{phone="42" primary="phone"}\n:::'), /Неизвестный атрибут primary/)
})
