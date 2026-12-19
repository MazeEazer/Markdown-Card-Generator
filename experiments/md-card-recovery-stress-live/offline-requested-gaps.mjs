import assert from 'node:assert/strict'
import { generateSite, ModelNotReachedError, DEFAULT_MODEL } from '../../src/document/generation/generate.ts'
import { parseDsl, serializeDsl } from '../../src/document/dsl.ts'
import { buildGenerationRun } from '../../src/document/generation/journal.ts'
import { validateDocument } from '../../src/document/validate.ts'

const header = ':::header\n# Мастерская\n:::'
const useful = header + '\n\n:::text[Условия]\nРабота по записи.\n:::'
const damaged = useful + '\n\nПосторонняя строка.'
const unknown = ':::custom[Условия]\nРабота по записи.\n:::'
const scenarios = [
  { id: 'F04', replies: [header + '\n\n' + unknown, 'bad replacement', 'bad replacement', header + '\n\n' + unknown], outcome: 'error', reason: 'invalid-dsl' },
  { id: 'F14', replies: [damaged, ''], outcome: 'recovered', reason: 'invalid-dsl', source: 1 },
  { id: 'F15', replies: ['', ''], outcome: 'error', reason: 'invalid-dsl' },
  { id: 'F17', replies: [damaged, new ModelNotReachedError('offline', 'unavailable')], outcome: 'recovered', reason: 'model-error', source: 1 },
  { id: 'F19', replies: [damaged, { text: '', finishReason: 'blacklist' }], outcome: 'error', reason: 'refused' },
]
for (const { id, replies, outcome, reason, source } of scenarios) {
  let calls = 0
  const description = 'Мастерская работает по предварительной записи.'
  const result = await generateSite({
    description, model: DEFAULT_MODEL, deadlineMs: 120_000,
    askGigaChat: async () => {
      assert(calls < replies.length)
      const reply = replies[calls++]
      if (reply instanceof Error) throw reply
      return typeof reply === 'string' ? { text: reply, finishReason: 'stop' } : reply
    },
  })
  assert.equal(calls, replies.length)
  assert.equal(result.outcome, outcome)
  assert.equal(result.failureReason, reason)
  if (source) {
    assert.equal(result.selectedAttempt, source)
    assert.equal(serializeDsl(result.document).trimEnd(), useful)
    assert(!validateDocument(parseDsl(serializeDsl(result.document)).document).some(d => d.severity === 'error'))
  } else assert.equal(result.document, null)
  const run = buildGenerationRun(result, {
    runId: 'offline', userId: 'offline', siteId: null, model: DEFAULT_MODEL, business: null,
    prompt: description, promptVersion: 'offline', promptBaseVersion: 'offline', params: {},
  })
  assert.equal(run.attempts.filter(a => a.stage === 'model').length, calls)
  assert.equal(run.attempts.filter(a => a.is_final).length, 1)
  if (source) assert.equal(run.params.selected_attempt, source)
  console.log(JSON.stringify({ id, outcome, reason, calls, source }))
}
