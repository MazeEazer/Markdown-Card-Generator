import assert from 'node:assert/strict'
import { test } from 'node:test'
import { decodeModelDsl } from '../src/document/generation/decode.ts'
import { generateSite, MAX_BLOCK_REPAIRS } from '../src/document/generation/generate.ts'

const header = ':::header\nname: Борода\n:::'
const about = ':::text[О нас]\nРаботаем с 2010 года.\n:::'
const brokenServices = ':::services\ntitle: Услуги\nitems:\n  - price: "1500"\n:::'
const fixedServices = ':::services\ntitle: Услуги\nitems:\n  - title: Стрижка\n    price: "1500"\n:::'
const description = 'Барбершоп Борода. Работаем с 2010 года. Стрижка 1500 руб.'

test('детерминированная нормализация чинит однозначные ошибки записи', () => {
  const source = `:::header
name: Борода
theme: unknown
contacts:
  phone: +7 900 123-45-67
  telegram: @boroda
:::

:::services[Услуги]
items:
  - title: Стрижка
    price: "1500"
:::`
  const repaired = decodeModelDsl(source, description)
  assert(repaired.ok)
  assert.deepEqual(repaired.document.phone, '+7 900 123-45-67')
  assert.equal(repaired.document.theme, undefined)
  assert.equal(repaired.document.contacts?.telegram, '@boroda')
  assert.deepEqual(repaired.document.sections, [
    { type: 'services', title: 'Услуги', items: [{ title: 'Стрижка', price: '1500' }] },
  ])
  assert(repaired.fixedCodes.includes('header-phone'))
  assert(repaired.fixedCodes.includes('header-quote-at'))
  assert(repaired.fixedCodes.includes('header-theme'))
  assert(repaired.fixedCodes.includes('dsl-yaml-label'))
})

test('точечный ремонт отправляет только сломанную секцию и сохраняет остальные', async () => {
  const raw = [header, about, brokenServices].join('\n\n')
  const requests: string[] = []
  const result = await generateSite({
    description, model: 'GigaChat-3-Ultra', deadlineMs: 10_000,
    askGigaChat: async (_model, _prompt, request) => {
      requests.push(request)
      return { text: requests.length === 1 ? raw : fixedServices }
    },
  })

  assert.equal(result.outcome, 'valid')
  assert.equal(requests.length, 2)
  assert.match(requests[1], /price/u)
  assert.doesNotMatch(requests[1], /:::text\[О нас\]/u)
  assert.deepEqual(result.document?.sections, [
    { type: 'text', title: 'О нас', content: 'Работаем с 2010 года.' },
    { type: 'services', title: 'Услуги', items: [{ title: 'Стрижка', price: '1500' }] },
  ])
})

test('ремонт, потерявший цену, отклоняется и заменяется текстом', async () => {
  const raw = [header, about, brokenServices].join('\n\n')
  let calls = 0
  const result = await generateSite({
    description, model: 'GigaChat-3-Ultra', deadlineMs: 10_000,
    askGigaChat: async () => {
      calls++
      return { text: calls === 1 ? raw : ':::services\ntitle: Услуги\nitems:\n  - title: Стрижка\n:::' }
    },
  })

  assert.equal(calls, 1 + MAX_BLOCK_REPAIRS)
  assert.equal(result.outcome, 'recovered')
  const sections = result.document?.sections ?? []
  assert(sections[1]?.type === 'text')
  assert.match(sections[1].content, /1500/u)
})

test('после двух неудачных точечных ремонтов содержание блока сохраняется текстом', async () => {
  const raw = [header, about, ':::table\ntitle: Цены\nheaders: [Товар]\nrows: [["Стрижка", "1500"]]\n:::'].join('\n\n')
  let calls = 0
  const result = await generateSite({
    description, model: 'GigaChat-3-Ultra', deadlineMs: 10_000,
    askGigaChat: async () => { calls++; return { text: raw } },
  })

  assert.equal(calls, 1 + MAX_BLOCK_REPAIRS)
  assert.equal(result.outcome, 'recovered')
  assert.equal(result.failureReason, 'invalid-document')
  const sections = result.document?.sections ?? []
  assert.deepEqual(sections[0], { type: 'text', title: 'О нас', content: 'Работаем с 2010 года.' })
  assert(sections[1]?.type === 'text')
  assert.match(sections[1].content, /Стрижка/u)
  assert.match(sections[1].content, /1500/u)
  assert.doesNotMatch(sections[1].content, /headers|rows/u)
})
