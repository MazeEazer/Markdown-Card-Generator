import assert from 'node:assert/strict'
import { test } from 'node:test'
import { parseDsl, serializeDsl } from '../src/document/dsl.ts'
import { generateSite } from '../src/document/generation/generate.ts'

const raw = `:::header
# Музей
:::

:::amenities[Удобства]
- :amenity[storage]{text="Ячейки для рюкзаков"}
- :amenity[parking]{text="Парковки нет"}
:::`

async function run(description: string, text = raw) {
  const result = await generateSite({
    description, model: 'GigaChat-3-Ultra',
    deadlineMs: 1000, minAttemptMs: 1001, now: () => 0, askGigaChat: async () => ({ text }),
  })
  assert.equal(result.outcome, 'success')
  return serializeDsl(result.document!)
}

test('генерация не переписывает валидный документ и сохраняет отрицание', async () => {
  const description = 'Музей. Для посетителей есть ячейки для рюкзаков. Парковки нет.'
  const dsl = await run(description)
  assert.equal(dsl, serializeDsl(parseDsl(raw).document))
  assert.match(dsl, /:amenity\[storage\]/)
  assert.match(dsl, /:amenity\[parking\]/)
  assert.match(dsl, /Парковки нет/)
})

test('закрытый адрес не переписывается после ответа модели', async () => {
  const description = 'Музей. Домашний адрес: Казань, ул. Тихая, 72. Адрес не публиковать. Парковки нет.'
  const leak = raw + '\n\n:::text[Адрес]\nКазань, ул. Тихая, 72\n:::'
  const result = await generateSite({
    description, model: 'GigaChat-3-Ultra', deadlineMs: 60_000,
    askGigaChat: async () => ({ text: leak }),
  })
  assert.equal(result.outcome, 'success')
  assert.equal(result.attempts.length, 1)
  assert.deepEqual(result.document?.sections.at(-1), { type: 'text', title: 'Адрес', content: 'Казань, ул. Тихая, 72' })
})
