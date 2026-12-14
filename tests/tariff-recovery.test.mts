import assert from 'node:assert/strict'
import { test } from 'node:test'
import { stringify } from 'yaml'
import { createServer } from 'vite'
import { parseDsl } from '../src/document/dsl.ts'
import { generateSite } from '../src/document/generation/generate.ts'
import { DSL_EXAMPLE } from '../src/document/generation/prompt.ts'

const header = ':::header\nname: "Ателье"\n:::\n\n'

async function generate(description: string, text: string) {
  return await generateSite({
    description, model: 'GigaChat-3-Ultra', deadlineMs: 10_000,
    askGigaChat: async () => ({ text, finishReason: 'stop' }),
  })
}

test('единая форма YAML выражает все 11 типов без расширения грамматики', () => {
  const { sections, ...site } = parseDsl(DSL_EXAMPLE).document
  const block = (name: string, fields: object) => `:::${name}\n${stringify(fields, { lineWidth: 0 }).trimEnd()}\n:::`
  const yaml = [block('header', site), ...sections.map(({ type, ...fields }) => block(type, fields))].join('\n\n')
  assert.deepEqual(parseDsl(yaml).document, { ...site, sections })
})

test('валидное расписание и адрес сохраняются дословно', async () => {
  const raw = ':::header\nname: Кофейня\ncity: Петрозаводск\naddress: пр-т Ленина, 10\n:::\n\n' +
    ':::hours[Расписание]\n- пн, ср, пт: 07:30–21:00\n- вт, чт: 09:00–21:00\n' +
    '- сб: 10:00–14:00\n- вс: выходной\n:::'
  const source = 'Кофейня «Север» в Петрозаводске на проспекте Ленина, 10. ' +
    'Работаем пн, ср, пт 07:30–21:00, вт, чт 09:00–21:00, сб 10:00–14:00, вс выходной.'
  const result = await generate(source, raw)
  assert.equal(result.outcome, 'valid')
  assert.equal(result.document?.address, 'пр-т Ленина, 10')
  assert.deepEqual(result.document?.sections.find(({ type }) => type === 'hours'), {
    type: 'hours', title: 'Расписание',
    lines: ['пн, ср, пт: 07:30–21:00', 'вт, чт: 09:00–21:00', 'сб: 10:00–14:00', 'вс: выходной'],
  })
})

test('произвольное удобство сохраняется без смысловой проверки', async () => {
  const raw = header + ':::amenities\ntitle: Удобства\nitems:\n  - key: tool\n    text: Подставки для крупного формата в мастерской\n:::'
  const result = await generate('В мастерской можно рисовать. Там же есть подставки для крупного формата.', raw)
  assert.equal(result.outcome, 'valid')
  assert.deepEqual(result.document?.sections[0], {
    type: 'amenities', title: 'Удобства',
    items: [{ key: 'tool', text: 'Подставки для крупного формата в мастерской' }],
  })
})

test('публичный город виден в HTML, а закрытый адрес запускает ремонт', async (t) => {
  const vite = await createServer({ server: { middlewareMode: true, ws: false }, envDir: false })
  t.after(() => vite.close())
  const { exportHtml } = await vite.ssrLoadModule('/src/lib/exportHtml.tsx')
  const { resolveTheme } = await vite.ssrLoadModule('/src/lib/themeEngine.ts')
  const description = 'Работаем онлайн из Кирова. Домашний адрес не публиковать: ул. Скрытая, 91. ' +
    'Почта для сайта bureau@example.org.'
  const leak = ':::header\nname: Онлайн-бюро\ncity: Киров\naddress: ул. Скрытая, 91\ncontacts:\n  email: bureau@example.org\n:::\n\n' +
    ':::text[Формат]\nРаботаем онлайн.\n:::\n\n:::contacts[Контакты]\n:::'
  const clean = leak.replace('address: ул. Скрытая, 91\n', '')
  const replies = [leak, clean]
  const result = await generateSite({
    description, model: 'GigaChat-3-Ultra', deadlineMs: 10_000,
    askGigaChat: async () => ({ text: replies.shift()! }),
  })
  assert.equal(result.outcome, 'valid')
  assert.equal(result.attempts.length, 2)
  assert.equal(result.document?.city, 'Киров')
  assert.equal(result.document?.address, undefined)
  const { html } = exportHtml(result.document!, resolveTheme(result.document!))
  assert.match(html.split('<body')[1], /Киров/)
  assert.doesNotMatch(html, /Скрытая/)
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
