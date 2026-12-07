import assert from 'node:assert/strict'
import { test } from 'node:test'
import { parseDsl, serializeDsl } from '../src/document/dsl.ts'
import type { DocumentJson } from '../src/document/schema/document.ts'
import { validateDocument } from '../src/document/validate.ts'

const header = '---\nname: Мастерская\n---\n\n'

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
  assert.match(source, /:::::text/)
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
    ['---\nname: Мастерская', /шапки/],
    ['---\nname: А\nname: Б\n---', /unique/],
    [header + ':::contacts\ntitle: A', /закрывающую/],
    [header + ':::text\ntitle: A\n\nАбзац\n\n:::contacts\ntitle: Б\n:::', /Закройте предыдущую/],
    [header + ':::map\ntitle: A\ntitle: B\n:::', /unique/],
    [header + ':::other\ntitle: A\n:::', /неизвестный тип/],
    [header + ':::map\ntitle: A\ntype: contacts\n:::', /Тип секции/],
    [header + ':::code\ntitle: A\n\n```js\nlet x = 1;\n:::', /Закройте ограду/],
    [header + ':::table\ntitle: A\n\n| A | B |\n:::',
      /Ожидается одна таблица/],
  ] as const) assert.throws(() => parseDsl(source), error, source)

  const invalidTable = header + ':::table\ntitle: A\nheaders: [A, B]\nrows: [[C]]\n:::'
  assert(validateDocument(parseDsl(invalidTable).document).some(({ code, severity }) =>
    code === 'table-width' && severity === 'error'))
})
