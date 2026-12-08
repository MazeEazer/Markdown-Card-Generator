import assert from 'node:assert/strict'
import { test } from 'node:test'
import { isTypedDsl, parseTypedDsl, recoverTypedDsl, serializeTypedDsl } from '../src/document/typedDsl.ts'
import type { DocumentJson } from '../src/document/schema/document.ts'
import { validateDocument } from '../src/document/validate.ts'

const full: DocumentJson = {
  name: 'Мастерская «ВелоДом»',
  title: 'Ремонт и сборка велосипедов.',
  theme: 'minimal',
  accent: '#225daa',
  business: 'other',
  currency: 'RUB',
  avatar: 'https://example.org/logo.png',
  location: 'Самара',
  phone: '+7 999 123-45-67',
  city: 'Самара',
  address: 'ул. Мира, 15',
  contacts: {
    telegram: 'cycle_repair',
    whatsapp: '+7 999 123-45-67',
    vk: 'cycle_repair',
    max: 'https://max.ru/u/f9LHodD0cOKGmHmt',
    instagram: 'cycle.repair',
    email: 'hello@example.org',
    website: 'https://example.org',
    primary: 'telegram',
  },
  links: [{ label: 'Записаться [важно]', url: 'https://example.org/booking', icon: 'link' }],
  sections: [
    { type: 'text', title: 'О мастерской', content: '### Работаем по записи\n\n- Ремонтируем **шоссейные** велосипеды.\n\n## Свои правила\n\n> Диагностика перед ремонтом.' },
    { type: 'table', title: 'Цены', headers: ['Работа | деталь', 'Стоимость'], rows: [['Замена камеры', '500 ₽'], ['', '']] },
    {
      type: 'services',
      title: 'Услуги',
      items: [
        { title: 'Настройка тормозов', price: 'от 500', duration: '30 мин', description: 'Проверка и регулировка' },
        { title: 'Сборка', description: 'Первая\nвторая' },
      ],
    },
    {
      type: 'cards',
      title: 'Проекты',
      items: [
        { title: 'Сборка велосипеда', icon: 'rocket', url: 'https://example.org/project', tags: 'сборка, ремонт', description: 'Подбор деталей.' },
        { title: 'Консультация' },
      ],
    },
    { type: 'accordion', title: 'Вопросы', items: [{ title: 'Нужно записываться?', content: 'Да, напишите мастеру.\n\n- Укажите модель' }] },
    { type: 'code', title: 'Пример', lang: 'js', code: 'const s = "```";\n:::' },
    { type: 'hours', title: 'Расписание', lines: ['пн–пт: 10:00–19:00', 'выходные: выходной'] },
    {
      type: 'reviews',
      title: 'Отзывы',
      items: [
        { author: 'Алексей', text: 'Всё сделали вовремя.', rating: '5', date: 'октябрь 2026' },
        { text: 'Без автора.' },
      ],
    },
    { type: 'amenities', title: 'Удобства', items: [{ key: 'wifi', text: 'для посетителей' }, { key: 'parking' }] },
    { type: 'map', title: 'Как добраться', address: 'ул. Мира, 15' },
    { type: 'map', title: 'Без адреса' },
    { type: 'contacts', title: 'Контакты' },
  ],
}

test('типизированные заголовки сохраняют все 11 типов, шапку и порядок', () => {
  const source = serializeTypedDsl(full)
  assert(isTypedDsl(source))
  assert(!source.includes(':::header') && !source.includes(':::text'))
  assert.match(source, /^# Мастерская «ВелоДом»$/m)
  assert.match(source, /^## code: Пример$/m)
  assert.match(source, /^````js$/m)

  const { document, parts } = parseTypedDsl(source)
  assert.deepEqual(document, full)
  assert.equal(parts.length, full.sections.length + 1)
  assert.deepEqual(parseTypedDsl(serializeTypedDsl(document)).document, full)
  assert.deepEqual(validateDocument(document).filter(({ severity }) => severity === 'error'), [])
})

test('добавление, удаление, перестановка и правка секций не трогают остальные', () => {
  const { document } = parseTypedDsl(serializeTypedDsl(full))
  const next: DocumentJson = {
    ...document,
    phone: '+7 999 765-43-21',
    sections: [
      { type: 'hours', title: 'Когда работаем', lines: ['ежедневно: 10:00–20:00'] },
      ...document.sections.filter(({ type }) => type !== 'accordion').slice(0, 2),
      { type: 'text', title: 'Добавлено', content: 'Новый абзац.' },
    ],
  }
  const parsed = parseTypedDsl(serializeTypedDsl(next)).document
  assert.equal(parsed.phone, '+7 999 765-43-21')
  assert.deepEqual(parsed.sections, next.sections)
})

test('обычные H2 и H3 внутри text остаются содержимым и не теряются', () => {
  const source = [
    '# Сайт',
    '',
    '## text: История',
    '',
    'Первый абзац.',
    '',
    '## Услуги',
    '',
    'Обычный заголовок без типа.',
    '',
    '### Подзаголовок',
    '',
    '- пункт',
    '',
    '## contacts: Контакты',
  ].join('\n')
  const { document } = parseTypedDsl(source)
  assert.equal(document.sections[0].type, 'text')
  assert.match((document.sections[0] as Extract<DocumentJson['sections'][number], { type: 'text' }>).content, /## Услуги/)
  assert.match((document.sections[0] as Extract<DocumentJson['sections'][number], { type: 'text' }>).content, /### Подзаголовок/)
  assert.deepEqual(document.sections[1], { type: 'contacts', title: 'Контакты' })
})

test('контактный список поднимается в шапку, повторное сохранение пишет канонический вид', () => {
  const source = [
    '# Сайт',
    '',
    '## contacts: Контакты',
    '',
    '- Телефон: +7 999 123-45-67',
    '- Город: Самара',
    '- Адрес: ул. Мира, 15',
    '- [Telegram](https://t.me/cycle_repair)',
    '- [Почта](mailto:hello@example.org)',
    '- [Сайт](https://example.org)',
    '- Основной: telegram',
  ].join('\n')
  const { document } = parseTypedDsl(source)
  assert.equal(document.phone, '+7 999 123-45-67')
  assert.equal(document.city, 'Самара')
  assert.equal(document.address, 'ул. Мира, 15')
  assert.deepEqual(document.contacts, {
    telegram: 'https://t.me/cycle_repair',
    email: 'hello@example.org',
    website: 'https://example.org',
    primary: 'telegram',
  })
  assert.deepEqual(document.sections, [{ type: 'contacts', title: 'Контакты' }])
  const canonical = serializeTypedDsl(document)
  assert.match(canonical, /- contacts\.telegram: https:\/\/t\.me\/cycle_repair/)
  assert.match(canonical, /## contacts: Контакты\n$/)
  assert.deepEqual(parseTypedDsl(canonical).document, document)
})

test('текст после таблицы сохраняется отдельным разделом, а не теряется', () => {
  const source = [
    '# Прайс',
    '',
    '## table: Цены',
    '',
    '| Работа | Цена |',
    '| --- | --- |',
    '| Замена | 500 |',
    '',
    'Цены указаны без запчастей.',
  ].join('\n')
  const { document } = parseTypedDsl(source)
  assert.deepEqual(document.sections, [
    { type: 'table', title: 'Цены', headers: ['Работа', 'Цена'], rows: [['Замена', '500']] },
    { type: 'text', title: 'Дополнительно', content: 'Цены указаны без запчастей.' },
  ])
})

test('специальные символы в шапке, ячейках и тексте переживают round-trip', () => {
  const document: DocumentJson = {
    name: 'Ремонт: #1 *любой* [x]',
    title: 'Две\nстроки - и > символы',
    accent: '#112233',
    sections: [
      { type: 'text', title: 'Кавычки " и \\', content: '# Заголовок\n\n- [ссылка](https://example.org)\n\n| A | B |\n| - | - |' },
      { type: 'table', title: 'Цены *акция*', headers: ['A \\ B', 'Работа | деталь'], rows: [['отступ', '# не заголовок']] },
      { type: 'hours', title: 'Символы', lines: ['пн: 10:00–19:00, #1'] },
      { type: 'cards', title: 'Карточки', items: [{ title: 'A * B _ C', description: 'Описание.' }] },
    ],
  }
  const source = serializeTypedDsl(document)
  assert.match(source, /^# Ремонт: #1 \\\*любой\\\* \\\[x]$/m)
  assert.deepEqual(parseTypedDsl(source).document, document)
})

test('ошибки формата локализуются и не молчат', () => {
  for (const [source, error] of [
    [':::header\n# A\n:::', /Начните сайт с заголовка/],
    ['# A\n\n- wrong: x\n', /Неизвестное поле шапки wrong/],
    ['# A\n\n## services: Услуги\n\n| Название | Цена | Цена |\n| --- | --- | --- |\n| A | 1 | 2 |', /столбцы/],
    ['# A\n\n## hours: Часы\n\n- Утро\n  - вложение', /отдельный пункт/],
    ['# A\n\n## amenities: Удобства\n\n- Душ', /Неизвестное удобство/],
    ['# A\n\n## code: Код\n\n```js\nlet x = 1;', /Закройте ограду/],
    ['# A\n\n## contacts: Контакты\n\n- Телефон: +7 999 123-45-67\n- Телефон: +7 999 765-43-21', /задан дважды/],
  ] as const) assert.throws(() => parseTypedDsl(source), error, source)
})

test('сломанная специализированная секция сохраняется как text при восстановлении', () => {
  const source = [
    '# Сайт',
    '',
    '## amenities: Удобства',
    '',
    '- Душ',
    '',
    '## hours: Часы',
    '',
    '- пн: 10:00–19:00',
  ].join('\n')
  const { document, errors } = recoverTypedDsl(source)
  assert(errors.some((error) => /Неизвестное удобство/.test(error)))
  assert.deepEqual(document?.sections, [
    { type: 'text', title: 'Удобства', content: '- Душ' },
    { type: 'hours', title: 'Часы', lines: ['пн: 10:00–19:00'] },
  ])
  assert.throws(() => parseTypedDsl(source), /Неизвестное удобство/)
})

test('конфликт контактов в шапке и секции — диагностика, а не тихий выбор', () => {
  const source = [
    '# Сайт',
    '',
    '- phone: +7 999 123-45-67',
    '',
    '## contacts: Контакты',
    '',
    '- Телефон: +7 999 765-43-21',
  ].join('\n')
  assert.throws(() => parseTypedDsl(source), /дважды/)
})
