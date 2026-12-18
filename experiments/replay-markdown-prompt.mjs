import assert from 'node:assert/strict'
import { readFileSync, readdirSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { generateSite, ModelNotReachedError } from '../src/document/generation/generate.ts'
import { serializeDsl } from '../src/document/dsl.ts'
import { decodeModelDsl } from '../src/document/generation/decode.ts'
import { hasMissingPrimary, validateDocument } from '../src/document/validate.ts'

const [directory, baselinePath, primaryMode] = process.argv.slice(2)
const markdown = { generateSite, ModelNotReachedError, serializeDsl, decodeModelDsl }
const baseline = baselinePath && await import(pathToFileURL(resolve(baselinePath)).href)
const records = readdirSync(directory).filter((name) => /^\d{2}-markdown\.json$/.test(name) ||
  baseline && /^\d{2}-yaml\.json$/.test(name)).sort()
assert.equal(records.length, baseline ? 24 : 12)
const replayed = []
for (const name of records) {
  const { description, firstValid, dsl, result } = JSON.parse(readFileSync(join(directory, name), 'utf8'))
  const driver = name.endsWith('-yaml.json') ? baseline : markdown
  let elapsed = 0
  let index = 0
  const replay = await driver.generateSite({
    description, model: 'GigaChat-3-Ultra', systemPrompt: result.systemPrompt,
    deadlineMs: 120_000, requestTimeoutMs: 90_000, minAttemptMs: 20_000, now: () => elapsed,
    askGigaChat: async (_model, systemPrompt, request) => {
      const expected = result.attempts[index++]
      assert.ok(expected, name)
      assert.equal(systemPrompt, result.systemPrompt, name)
      assert.equal(request, expected.request, name)
      elapsed += expected.latencyMs
      if (expected.reply) return expected.reply
      if (!expected.reachedModel) {
        const busy = /429/.test(expected.error) || result.outcome === 'busy' && index === result.attempts.length
        throw new driver.ModelNotReachedError(expected.error, busy ? 'busy' : 'unavailable')
      }
      throw new Error(expected.error)
    },
  })
  const first = driver.decodeModelDsl(replay.attempts[0]?.reply?.text ?? '')
  assert.equal(first.ok && replay.attempts[0].reply?.finishReason !== 'length' &&
    (primaryMode !== '--strict-primary' || driver !== markdown || !hasMissingPrimary(first.document)) &&
    !validateDocument(first.document).some(({ severity }) => severity === 'error'), firstValid, name)
  assert.equal(replay.outcome, result.outcome, name)
  assert.equal(replay.failureReason, result.failureReason, name)
  assert.equal(replay.attempts.length, result.attempts.length, name)
  assert.deepEqual(replay.document, result.document, name)
  assert.deepEqual(replay.partial, result.partial, name)
  assert.equal(replay.document ? driver.serializeDsl(replay.document) : null, dsl, name)
  replayed.push({ id: baseline ? name.slice(0, -5) : name.slice(0, 2), outcome: replay.outcome, firstValid, hasDocument: Boolean(dsl), attempts: index })
}
console.log(JSON.stringify(replayed, null, 2))
