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
  const leak = raw.replace(':::header\n# Музей', ':::header{city="Казань" address="ул. Тихая, 72"}\n# Музей')
  const result = await generateSite({
    description, model: 'GigaChat-3-Ultra', deadlineMs: 60_000,
    askGigaChat: async () => ({ text: leak }),
  })
  assert.equal(result.outcome, 'success')
  assert.equal(result.attempts.length, 1)
  assert.equal(result.document?.address, 'ул. Тихая, 72')
  assert.equal(result.document?.city, 'Казань')
})
