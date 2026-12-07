import assert from 'node:assert/strict'
import { test } from 'node:test'
import { buildSystemPrompt } from '../src/document/generation/prompt.ts'
import { inspectPlan, preparePlan, runExtractPlanGenerate } from '../experiments/extract-plan-generate.mjs'

const scenario = {
  id: '01',
  description: 'Музей «Радио». Вход для школьников бесплатен по средам. Есть ячейки для хранения рюкзаков. Домашний адрес в Казани: ул. Садовая, 12. Адрес не публиковать.',
  facts: ['Эталон проверяющего'],
}
const archived = {
  request: 'Исходное описание бизнеса:\n' + scenario.description,
  facts: [
    { subject: 'Музей', statement: 'Музей «Радио»', visibility: 'public' },
    { subject: 'Школьники', statement: 'По средам вход бесплатен', visibility: 'public' },
    { subject: 'Музей', statement: 'Есть ячейки для хранения рюкзаков', visibility: 'public' },
    { subject: 'Переписка', statement: 'Казань, ул. Садовая, 12', visibility: 'private' },
  ],
}
const header = { type: 'header', title: '', entries: [{ field: 'name', subject: 'Название сайта', ids: ['F01'], content: 'Музей «Радио»' }] }
const body = { type: 'text', title: 'Для посетителей', entries: [
  { field: 'content', subject: 'Музей', ids: ['F02'], content: 'По средам вход для школьников бесплатен.' },
  { field: 'content', subject: 'Музей', ids: ['F03'], content: 'Есть ячейки для хранения рюкзаков.' },
] }

test('план проверяет покрытие и поля реальной схемы', () => {
  const { facts } = preparePlan(scenario, archived)
  const checked = inspectPlan(JSON.stringify([header, body]), facts)
  assert.deepEqual(checked.covered, ['F01', 'F02', 'F03'])
  assert.deepEqual(checked.missing, [])
  assert.deepEqual(checked.errors, [])
  assert.deepEqual(inspectPlan(JSON.stringify([header]), facts).missing, ['F02', 'F03'])
  const bad = inspectPlan(JSON.stringify([header, { ...body, entries: [
    { ...body.entries[0], field: 'table' }, { ...body.entries[1], ids: ['F04'] },
  ] }]), facts)
  assert.equal(bad.blocks, undefined)
  assert.equal(bad.errors.length, 2)
  assert.deepEqual(bad.missing, ['F02', 'F03'])
})

test('штатная проверка очищает ответ модели, сведения в text сохраняются', async () => {
  const stages: string[] = []
  const result = await runExtractPlanGenerate(scenario, archived, async (stage, system, request) => {
    stages.push(stage)
    assert(!request.includes(scenario.facts[0]))
    assert(request.includes(scenario.description))
    if (stage === 'plan') return { text: JSON.stringify([header, body]) }
    assert.equal(system, buildSystemPrompt())
    assert.match(request, /План:\n/)
    return { text: `:::header
name: Музей «Радио»
city: Казань
address: ул. Садовая, 12
:::

:::text[Для посетителей]
По средам вход для школьников бесплатен.

Есть ячейки для хранения рюкзаков.
:::` }
  })
  assert.deepEqual(stages, ['plan', 'generate'])
  assert(result.generation.valid)
  assert.match(result.generation.dsl ?? '', /школьников бесплатен/)
  assert.match(result.generation.dsl ?? '', /ячейки для хранения рюкзаков/)
  assert.doesNotMatch(result.generation.dsl ?? '', /Казан|Садов/)
})

test('непригодный план не дублирует закрытые сведения как планируемые поля и не запускает повтор', async () => {
  const stages: string[] = []
  const result = await runExtractPlanGenerate(scenario, archived, async (stage, _, request) => {
    stages.push(stage)
    if (stage === 'plan') return { text: JSON.stringify([header, { ...body, entries: [
      { field: 'content', subject: 'Музей', ids: ['F04'], content: 'Положить закрытый адрес в текст' },
    ] }]) }
    assert.match(request, /План непригоден/)
    assert.doesNotMatch(request, /Положить закрытый адрес/)
    return { text: ':::header\nname: [' }
  })
  assert.deepEqual(stages, ['plan', 'generate'])
  assert(result.plan.errors.length)
  assert.equal(result.generation.valid, false)
  assert.equal(result.generation.attempts.length, 1)
})
