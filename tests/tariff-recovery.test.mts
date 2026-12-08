import assert from 'node:assert/strict'
import { test } from 'node:test'
import { stringify } from 'yaml'
import { createServer } from 'vite'
import { parseDsl } from '../src/document/dsl.ts'
import { decodeModelDsl } from '../src/document/generation/decode.ts'
import { generateSite } from '../src/document/generation/generate.ts'
import { DSL_EXAMPLE } from '../src/document/generation/prompt.ts'

const header = ':::header\nname: "Ателье"\n:::\n\n'
const serviceRaw = [
  ':::services[Ремонт]', '| Название | Цена | Длительность |', '| - | - | - |',
  '| Куртка | 500 ₽ за вещь | Результат через два дня |', '',
  '| Название | Описание |', '| - | - |', '| Пальто | Только по записи |', ':::',
].join('\n')

async function generate(description: string, text: string) {
  return await generateSite({
    description, model: 'GigaChat-3-Ultra', deadlineMs: 10000,
    askGigaChat: async () => ({ text, finishReason: 'stop' }),
  })
}

test('несовпадающие колонки таблиц услуг восстанавливаются без изменения строгой грамматики', async () => {
  const raw = header + serviceRaw
  assert.throws(() => parseDsl(raw))
  const { document, outcome } = await generate('Куртка — 500 ₽ за вещь, результат через два дня. Пальто только по записи.', raw)
  assert.equal(outcome, 'valid')
  assert.deepEqual(document?.sections[0], { type: 'services', title: 'Ремонт', items: [
    { title: 'Куртка', price: '500 ₽ за вещь', description: 'Результат через два дня' },
    { title: 'Пальто', description: 'Только по записи' },
  ] })
  const unrelated = await generate('Брюки — 500 ₽ за вещь, результат через два дня. Пальто только по записи.', raw)
  const first = unrelated.document?.sections[0]
  assert(first?.type === 'services')
  assert.equal(first.items[0].duration, undefined)
  assert.equal(first.items[0].description, undefined)
  const unknownColumn = header + serviceRaw.replace('Длительность', 'Незнакомый столбец')
  assert.equal(decodeModelDsl(unknownColumn, '').ok, false)
  // Текст между таблицами не теряется: таблица остаётся, проза становится text.
  const withProse = decodeModelDsl(header +
    serviceRaw.replace('\n\n| Название', '\n\nМежду таблицами есть текст.\n\n| Название'), '')
  assert(withProse.ok)
  assert.deepEqual(withProse.document.sections.map(({ type }) => type), ['services', 'text', 'text'])
  assert.match(JSON.stringify(withProse.document.sections), /Между таблицами есть текст/u)
  assert.equal(decodeModelDsl(raw, '', 'length').ok, false)
  const tables = decodeModelDsl(header + ':::table[Ремонт]\n| A |\n| - |\n| Один |\n\n| B |\n| - |\n| Два |\n:::', '')
  assert(tables.ok)
  assert.deepEqual(tables.document.sections.map((section) => section.type === 'table' && section.rows), [[['Один']], [['Два']]])
})

test('подпись вместе с YAML исправляется, спорный заголовок сохраняет ошибку', () => {
  const raw = header + ':::services[Ремонт]\nitems:\n  - title: Куртка\n    price: 500 ₽ за вещь\n:::'
  assert.throws(() => parseDsl(raw))
  const repaired = decodeModelDsl(raw, '')
  assert(repaired.ok)
  assert.deepEqual(repaired.document.sections[0], {
    type: 'services', title: 'Ремонт', items: [{ title: 'Куртка', price: '500 ₽ за вещь' }],
  })
  const hours = decodeModelDsl(header + ':::hours[График]\nlines:\n  - "пн: 09:00–18:00"\n:::', '')
  assert(hours.ok)
  assert.deepEqual(hours.document.sections[0], { type: 'hours', title: 'График', lines: ['пн: 09:00–18:00'] })
  assert.equal(decodeModelDsl(raw.replace('    price: 500 ₽ за вещь', '    price: 500 ₽ за вещь\ntitle: Другой заголовок'), '').ok, false)
})

test('единая форма YAML выражает все 11 типов без расширения грамматики', () => {
  const { sections, ...site } = parseDsl(DSL_EXAMPLE).document
  const block = (name: string, fields: object) => `:::${name}\n${stringify(fields, { lineWidth: 0 }).trimEnd()}\n:::`
  const yaml = [block('header', site), ...sections.map(({ type, ...fields }) => block(type, fields))].join('\n\n')
  assert.deepEqual(parseDsl(yaml).document, { ...site, sections })
})

test('расписание с ведущим нулём и сокращённый проспект сохраняются при очистке', async () => {
  const raw = ':::header\nname: Кофейня\ncity: Петрозаводск\naddress: пр-т Ленина, 10\n:::\n\n' +
    ':::hours[Расписание]\nlines:\n  - "пн, ср, пт: 07:30–21:00"\n  - "вт, чт: 09:00–21:00"\n' +
    '  - "сб: 10:00–14:00"\n  - "вс: выходной"\n:::'
  const source = 'Кофейня «Север» в Петрозаводске на проспекте Ленина, 10. ' +
    'Работаем пн, ср, пт 07:30–21:00, вт, чт 09:00–21:00, сб 10:00–14:00, вс выходной.'
  const result = await generate(source, raw)
  assert.equal(result.outcome, 'valid')
  assert.equal(result.document?.address, 'пр-т Ленина, 10')
  assert.deepEqual(result.document?.sections.find(({ type }) => type === 'hours'), {
    type: 'hours', title: 'Расписание',
    lines: ['пн, ср, пт: 7:30–21:00', 'вт, чт: 9:00–21:00', 'сб: 10:00–14:00', 'вс: выходной'],
  })
})

test('публичное имя города при закрытом адресе требует самостоятельного разрешения', async () => {
  const raw = ':::header\nname: Ателье\ncity: Пермь\naddress: ул. Скрытая, 91\ncontacts:\n  email: atelier@example.org\n:::\n\n:::text[Формат]\nРаботаем онлайн.\n:::'
  const source = 'Работаем онлайн из Перми, Пермь можно публиковать. Домашний адрес не публиковать: ул. Скрытая, 91. Почта для сайта atelier@example.org.'
  const publicSite = (await generate(source, raw)).document
  assert.equal(publicSite?.city, 'Пермь')
  assert(!JSON.stringify(publicSite).includes('Скрытая'))
  const privateSite = (await generate(source + ' Пермь не публиковать.', raw)).document
  assert.equal(privateSite?.city, undefined)
})

test('нестандартное удобство переносится дословно без значка и без закрытых данных', async () => {
  const raw = header + ':::amenities\ntitle: Удобства\nitems:\n  - key: tool\n    text: Подставки для крупного формата в мастерской\n:::'
  const source = 'В мастерской можно рисовать. Там же есть подставки для крупного формата.'
  const text = (await generate(source, raw)).document?.sections[0]
  assert.deepEqual(text, { type: 'text', title: 'Дополнительная информация',
    content: 'В мастерской можно рисовать.\n\nТам же есть подставки для крупного формата.' })
  assert.equal((await generate('Подставки для крупного формата не публиковать.', raw)).document?.sections.length, 0)
  assert.equal((await generate('Есть стол и стул.', raw)).document?.sections.length, 0)
})

test('HTML показывает город и тариф, но не выводит выдуманных действий или неполных числовых цен', async (t) => {
  const vite = await createServer({ server: { middlewareMode: true, ws: false }, envDir: false })
  t.after(() => vite.close())
  const { exportHtml } = await vite.ssrLoadModule('/src/lib/exportHtml.tsx')
  const { resolveTheme } = await vite.ssrLoadModule('/src/lib/themeEngine.ts')
  const { document } = parseDsl(':::header\nname: Мастерская\ncity: Пермь\ncontacts:\n  email: test@example.org\n:::\n\n:::services[Правила]\n| Название | Цена | Описание |\n| - | - | - |\n| Посещение | 300 | за день |\n| Громкое чтение | | запрещено |\n:::\n\n:::contacts[Контакты]\n:::')
  const { html } = exportHtml(document, resolveTheme(document))
  assert.match(html.split('<body')[1], /Пермь/)
  assert.match(html, /за день/)
  assert.doesNotMatch(html, /Записаться|"price":|hasOfferCatalog/)
  const services = document.sections[0]
  assert.equal(services.type, 'services')
  if (services.type === 'services') delete services.items[0].description
  document.sections.push({ type: 'text', title: 'Условия', content: 'Тариф за день.' })
  assert.doesNotMatch(exportHtml(document, resolveTheme(document)).html, /"price":/)
})

test('явно разрешённый город вне справочника виден в HTML, закрытый адрес скрыт', async (t) => {
  const vite = await createServer({ server: { middlewareMode: true, ws: false }, envDir: false })
  t.after(() => vite.close())
  const { exportHtml } = await vite.ssrLoadModule('/src/lib/exportHtml.tsx')
  const { resolveTheme } = await vite.ssrLoadModule('/src/lib/themeEngine.ts')
  const raw = ':::header\nname: Онлайн-бюро\ncity: Киров\naddress: ул. Скрытая, 91\ncontacts:\n  email: bureau@example.org\n:::\n\n:::text[Формат]\nРаботаем онлайн.\n:::'
  const source = 'Работаем онлайн из Кирова. Киров можно публиковать. Домашний адрес не публиковать: ул. Скрытая, 91. Почта для сайта bureau@example.org.'
  const doc = (await generate(source, raw)).document!
  const { html } = exportHtml(doc, resolveTheme(doc))
  assert.match(html.split('<body')[1], /Киров/)
  assert.doesNotMatch(html, /Скрытая/)
  for (const denied of [source.replace('Киров можно публиковать.', ''), source + ' Киров не публиковать.']) {
    assert.equal((await generate(denied, raw)).document?.city, undefined)
  }
})

test('ошибочный общий график не скрывает дословное ограничение на отдельный день', async () => {
  const raw = header + ':::hours[График]\n- ср–пт: продажи\n- вт: только принимаем заявления\n:::'
  const result = await generate('По вторникам заявления только принимаем, справки не выдаём.', raw)
  assert.deepEqual(result.document?.sections, [{ type: 'text', title: 'Дополнительная информация',
    content: 'По вторникам заявления только принимаем, справки не выдаём.' }])
  const unrelated = await generate('По понедельникам заявления только принимаем, справки не выдаём.', raw)
  assert.deepEqual(unrelated.document?.sections, [])
})
