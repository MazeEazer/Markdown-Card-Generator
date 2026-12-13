import assert from 'node:assert/strict'
import { test } from 'node:test'
import { generateSite } from '../src/document/generation/generate.ts'
import { serializeDsl } from '../src/document/dsl.ts'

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

test('обработка сохраняет подтверждённое удобство и отрицание из исходного описания', async () => {
  const description = 'Музей. Для посетителей есть ячейки для рюкзаков. Парковки нет.'
  const dsl = await run(description)
  assert.match(dsl, /key: "storage"/)
  assert.match(dsl, /Парковки нет/)
  assert.doesNotMatch(dsl, /key: "parking"/)
  assert.doesNotMatch(await run('Музей. Парковки нет.'), /ячейки/iu)
})

test('адрес и закрытые сведения не возвращаются после очистки', async () => {
  const text = raw.replace('name: Музей', 'name: Музей\ncity: Казань\naddress: ул. Тихая, 72')
  const description = 'Музей. Домашний адрес: Казань, ул. Тихая, 72. Адрес не публиковать. Парковки нет.'
  assert.doesNotMatch(await run(description, text), /Казан|Тихая|72/)
})
