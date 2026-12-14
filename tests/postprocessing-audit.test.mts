import assert from 'node:assert/strict'
import { test } from 'node:test'
import { parseDsl, serializeDsl } from '../src/document/dsl.ts'
import { generateSite } from '../src/document/generation/generate.ts'

const raw = `:::header
name: Музей
:::

:::amenities
title: Удобства
items:
  - key: storage
    text: Ячейки для рюкзаков
  - key: parking
    text: Парковки нет
:::`

async function run(description: string, text = raw) {
  const result = await generateSite({
    description, model: 'GigaChat-3-Ultra',
    deadlineMs: 1000, minAttemptMs: 1001, now: () => 0, askGigaChat: async () => ({ text }),
  })
  assert.equal(result.outcome, 'valid')
  return serializeDsl(result.document!)
}

test('генерация не переписывает валидный документ и сохраняет отрицание', async () => {
  const description = 'Музей. Для посетителей есть ячейки для рюкзаков. Парковки нет.'
  const dsl = await run(description)
  assert.equal(dsl, serializeDsl(parseDsl(raw).document))
  assert.match(dsl, /key: "storage"/)
  assert.match(dsl, /key: "parking"/)
  assert.match(dsl, /Парковки нет/)
})

test('закрытый адрес запускает ремонт, а не вырезается из документа молча', async () => {
  const description = 'Музей. Домашний адрес: Казань, ул. Тихая, 72. Адрес не публиковать. Парковки нет.'
  const leak = raw.replace('name: Музей', 'name: Музей\ncity: Казань\naddress: ул. Тихая, 72')
  const clean = raw.replace('name: Музей', 'name: Музей\ncity: Казань')
  const replies = [leak, clean]
  const result = await generateSite({
    description, model: 'GigaChat-3-Ultra', deadlineMs: 60_000,
    askGigaChat: async () => ({ text: replies.shift()! }),
  })
  assert.equal(result.outcome, 'valid')
  assert.equal(result.attempts.length, 2)
  assert.equal(result.document?.address, undefined)
  assert.equal(result.document?.city, 'Казань')
  assert.doesNotMatch(serializeDsl(result.document!), /Тихая|72/u)
})
