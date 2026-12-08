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

const modes = ['current', 'minimal', 'gentle'] as const
const run = async (mode: typeof modes[number], description: string, text = raw) => {
  const result = await generateSite({
    postprocessingAudit: { mode, audit: () => {} }, description, model: 'GigaChat-3-Ultra',
    deadlineMs: 1000, minAttemptMs: 1001, now: () => 0, askGigaChat: async () => ({ text }),
  })
  assert.equal(result.outcome, 'valid')
  return serializeDsl(result.document!)
}

test('щадящий режим сохраняет подтверждённое нестандартное удобство и не объявляет парковку удобством', async () => {
  const description = 'Музей. Для посетителей есть ячейки для рюкзаков. Парковки нет.'
  const current = await run('current', description)
  assert.match(current, /key: "storage"/)
  assert.doesNotMatch(current, /key: "parking"|Парковки нет/)
  assert.match(await run('minimal', description), /key: "parking"/)
  const gentle = await run('gentle', description)
  assert.match(gentle, /key: "storage"/)
  assert.match(gentle, /Парковки нет/)
  assert.doesNotMatch(gentle, /key: "parking"/)
  assert.doesNotMatch(await run('gentle', 'Музей. Парковки нет.'), /ячейки/iu)
})

test('адрес и закрытые сведения не возвращаются ни в одном варианте', async () => {
  const text = raw.replace('name: Музей', 'name: Музей\ncity: Казань\naddress: ул. Тихая, 72')
  const description = 'Музей. Домашний адрес: Казань, ул. Тихая, 72. Адрес не публиковать. Парковки нет.'
  for (const mode of modes) {
    assert.doesNotMatch(await run(mode, description, text), /Казан|Тихая|72/)
  }
})
