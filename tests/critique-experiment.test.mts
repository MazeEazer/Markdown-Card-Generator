import assert from 'node:assert/strict'
import { test } from 'node:test'
import { assessRefinement, prepareCritique } from '../experiments/generate-critique-refine.mjs'

const first = ':::header\nname: "Мастерская"\n:::\n\n:::text[Условия]\nРаботаем по записи.\n:::'
const scenario = {
  id: '01', description: 'Мастерская работает по записи. Принимаем заказы только онлайн. Публичный контакт не указан.',
  facts: ['Разметка проверяющего, которую модель не должна увидеть'],
}

test('критик получает исходное описание, проверенный DSL и диагностику, без эталона', async () => {
  const prepared = await prepareCritique({ scenario, reply: { text: first } })
  assert(prepared.first.usable)
  assert(prepared.critique.user.includes(scenario.description))
  assert(prepared.critique.user.includes(prepared.first.dsl))
  assert.match(prepared.critique.user, /no-contacts/)
  assert(!prepared.critique.user.includes(scenario.facts[0]))
})

test('повреждённое уточнение не заменяет пригодный первый результат', async () => {
  const prepared = await prepareCritique({ scenario, reply: { text: first } })
  const refined = await assessRefinement(prepared, {
    requestHash: prepared.critique.requestHash, reply: { text: ':::header\nname: [' },
  })
  assert.equal(refined.decision, 'technical-rejection')
  assert.equal(refined.retainedDsl, prepared.first.dsl)
  assert.equal(refined.refined.usable, false)
})

test('валидное уточнение с потерей факта ждёт ручной оценки', async () => {
  const prepared = await prepareCritique({ scenario, reply: { text: first } })
  const requestHash = prepared.critique.requestHash
  const refined = await assessRefinement(prepared, {
    requestHash, reply: { text: ':::header\nname: "Мастерская"\n:::\n\n:::text[Формат]\nПринимаем заказы только онлайн.\n:::' },
  })
  assert.equal(refined.decision, 'manual-review')
  assert.match(refined.refined.dsl, /только онлайн/)
  assert.doesNotMatch(refined.refined.dsl, /по записи/)
  assert.equal(refined.retainedDsl, prepared.first.dsl)
  await assert.rejects(assessRefinement(prepared, { requestHash: 'wrong', reply: { text: first } }), /не соответствует/)
})
