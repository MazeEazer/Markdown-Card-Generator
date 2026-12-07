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
    location: 'Устаревшее поле',
    theme: 'noir',
    accent: '#112233',
    city: 'Самара',
    address: 'ул. Мира, 10',
    phone: '+79991234567',
    contacts: { primary: 'phone', email: 'site@example.org' },
    links: [{ label: 'Ссылка', url: 'https://example.org' }],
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
      { type: 'contacts', title: '' },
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

test('секции читают GFM-таблицу, обычную ограду кода и многострочный YAML', () => {
  const source = header + [
    ':::table\ntitle: Цены\n\n| Работа | Цена |\n| --- | --- |\n| А \\| Б | 500 |\n:::',
    '::::code\ntitle: Пример\n\n````js\nconst s = "```";\n:::\n````\n::::',
    ':::services\ntitle: Услуги\nitems:\n  - title: Настройка\n    price: "500"\n    description: |-\n      первая\n      вторая\n:::',
  ].join('\n\n')
  const { document } = parseDsl(source.replaceAll('\n', '\r\n'))
  assert.deepEqual(document.sections, [
    { type: 'table', title: 'Цены', headers: ['Работа', 'Цена'], rows: [['А | Б', '500']] },
    { type: 'code', title: 'Пример', lang: 'js', code: 'const s = "```";\r\n:::' },
    { type: 'services', title: 'Услуги', items: [{ title: 'Настройка', price: '500', description: 'первая\nвторая' }] },
  ])
})

test('парсер сообщает о незакрытой шапке, секциях и коде, повторных полях и неизвестных типах', () => {
  for (const [source, error] of [
    [':::header\n# Мастерская', /закрывающую/],
    [':::header\nname: А\nname: Б\n:::', /unique/],
    [header + ':::contacts\ntitle: A', /закрывающую/],
    [header + ':::text\ntitle: A\n\nАбзац\n\n:::contacts\ntitle: Б\n:::', /Закройте предыдущую/],
    [header + ':::map\ntitle: A\ntitle: B\n:::', /unique/],
    [header + ':::other\ntitle: A\n:::', /неизвестный тип/],
    [header + ':::map\ntitle: A\ntype: contacts\n:::', /Тип секции/],
    [header + ':::code\ntitle: A\n\n```js\nlet x = 1;\n:::', /Закройте ограду/],
    [header + ':::table\ntitle: A\n\n| A | B |\n:::',
      /тело секции table/],
  ] as const) assert.throws(() => parseDsl(source), error, source)

  const invalidTable = header + ':::table\ntitle: A\nheaders: [A, B]\nrows: [[C]]\n:::'
  assert(validateDocument(parseDsl(invalidTable).document).some(({ code, severity }) =>
    code === 'table-width' && severity === 'error'))
})

test('шапка, таблица услуг, список часов и атрибут карты используют обычный Markdown', () => {
  const source = `:::header{theme="noir" accent="#a78bfa" phone="+7 999 123-45-67"}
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

:::contacts[Контакты]
:::
`
  const { document } = parseDsl(source)
  assert.deepEqual(document, {
    name: 'Мастерская', title: 'Ремонт велосипедов', links: [{ label: 'Мастерская', url: 'https://example.org' }], theme: 'noir', accent: '#a78bfa', phone: '+7 999 123-45-67',
    sections: [
      { type: 'text', title: 'О нас', content: '- [Ссылка](https://example.org)' },
      { type: 'services', title: 'Услуги', items: [{ title: 'А | Б', price: '1500' }] },
      { type: 'hours', title: 'Расписание', lines: ['Пн–Пт: 10:00–20:00'] },
      { type: 'map', title: 'Карта', address: 'Ленина, 10 & двор' },
      { type: 'contacts', title: 'Контакты' },
    ],
  })
  assert.deepEqual(parseDsl(serializeDsl(document)).document, document)
})

test('атрибуты, столбцы и вложенность проверяются без пропуска данных', () => {
  for (const [source, error] of [
    [':::header{theme="glass" theme="noir"}\n# A\n:::', /Повторный атрибут/],
    [':::header{wrong="noir"}\n# A\n:::', /Неизвестный атрибут шапки/],
    [header + ':::unknown[A]\n:::', /Неизвестный тип/],
    [header + ':::text[A]{foo="x"}\nB\n:::', /Неизвестный атрибут/],
    [header + ':::text[A]{foo="x}\nB\n:::', /секция/],
    [header + ':::text[A]\nB\n\n:::contacts[C]\n:::', /Закройте предыдущую/],
    [header + ':::services[A]\n| Название | Цена | Цена |\n|---|---|---|\n| A | 1 | 2 |\n:::', /столбцы/],
    [header + ':::contacts[A]\n[Telegram](https://t.me/x)\n:::', /тело секции/],
    [header + ':::hours[A]\n- Утро\n  - вложение\n:::', /пунктом списка/],
  ] as const) assert.throws(() => parseDsl(source), error, source)
})

test('конвертер меняет прежнюю шапку DSL и сохраняет исходник секции', () => {
  const section = ':::text\ntitle: История\n\nТекст.\n:::'
  const source = '---\nname: Мастерская\n---\n\n' + section
  const migrated = convertStoredDsl({ dsl: source, document: { name: 'Устаревший JSON', sections: [] }, markdown: null })
  assert.equal(migrated, ':::header\nname: Мастерская\n:::\n\n' + section)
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

test('сериализатор оставляет YAML для значений, которые Markdown меняет', () => {
  const sections: DocumentJson['sections'] = [
    { type: 'services', title: 'Описание', items: [{ title: 'Ремонт', description: 'Первая\nвторая' }] },
    { type: 'services', title: 'Пустая цена', items: [{ title: 'Ремонт', price: '' }] },
    { type: 'table', title: 'Тарифы', headers: ['А', 'Б'], rows: [['  Услуга  ', '500']] },
    { type: 'hours', title: 'Точное расписание', lines: ['Пн: выходной\nСб: выходной'] },
    { type: 'code', title: 'Код', lang: '', code: 'let x = 1;\r' },
  ]
  for (const section of sections) {
    const source = serializeSection(section)
    assert(source.startsWith(`:::${section.type}\n`), source)
    assert.deepEqual(parseDsl(header + source).document.sections, [section])
  }
})
