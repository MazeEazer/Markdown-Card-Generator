import assert from 'node:assert/strict'
import { test } from 'node:test'
import { buildSystemPrompt } from '../src/document/generation/prompt.ts'
import { runExtractGenerate } from '../experiments/extract-generate.mjs'

const scenario = {
  id: '01',
  description: 'Ателье работает онлайн. Починка куртки — 500 рублей. Домашний адрес в Казани: ул. Садовая, 12. Адрес не публиковать.',
  facts: ['Эталон проверяющего'],
}

test('извлечение и генерация разделены, проверки используют исходное описание', async () => {
  const calls: string[] = []
  const result = await runExtractGenerate(scenario, async (stage, system, request) => {
    calls.push(stage)
    assert(!request.includes(scenario.facts[0]))
    assert(request.includes(scenario.description))
    if (stage === 'extract') {
      return { text: JSON.stringify([
        { subject: 'Починка куртки', statement: '800 рублей', visibility: 'public' },
        { subject: 'Ателье', statement: 'Казань, ул. Садовая, 12', visibility: 'private' },
      ]) }
    }
    assert.equal(system, buildSystemPrompt())
    assert.match(request, /800 рублей/)
    assert.match(request, /"private"/)
    return { text: `:::header
name: Ателье
city: Казань
address: ул. Садовая, 12
:::

:::services[Услуги]
| Название | Цена |
| --- | --- |
| Починка куртки | 800 |
:::` }
  })
  assert.deepEqual(calls, ['extract', 'generate'])
  assert.equal(result.extraction.facts.length, 2)
  assert(result.generation.valid)
  assert.doesNotMatch(result.generation.dsl ?? '', /Казан|Садов|800/)
})

test('ошибка JSON извлечения отмечается и не запускает дополнительную попытку', async () => {
  const calls: string[] = []
  const result = await runExtractGenerate(scenario, async (stage, _, request) => {
    calls.push(stage)
    if (stage === 'extract') return { text: '{"не массив":true}' }
    assert.match(request, /\[\]$/)
    return { text: ':::header\nname: [' }
  })
  assert.deepEqual(calls, ['extract', 'generate'])
  assert(result.extraction.error)
  assert.equal(result.generation.valid, false)
  assert.equal(result.generation.attempts.length, 1)
})
