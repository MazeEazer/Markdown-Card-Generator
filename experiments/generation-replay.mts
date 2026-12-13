// node experiments/generation-replay.mts BASELINE [RESULTS_ROOT]
import { readFileSync, readdirSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { isDeepStrictEqual } from 'node:util'
import { generateSite, ModelNotReachedError, DEFAULT_MODEL } from '../src/document/generation/generate.ts'
import { parseDsl, serializeDsl } from '../src/document/dsl.ts'
import { validateDocument } from '../src/document/validate.ts'
import { inspectSite } from './evaluate.mjs'

const [baseline, root = 'experiments/results'] = process.argv.slice(2)
if (!baseline) throw new Error('Укажите каталог с исходным src и доступными node_modules')
const previous = await import(pathToFileURL(resolve(baseline, 'src/document/generation/generate.ts')).href)

function phase(request: string) {
  if (request.includes('Исправь только перечисленные блоки')) return 'block'
  return request.includes('Твой ответ:') ? 'retry' : 'first'
}

type RecordedCall = {
  stage: string
  request: string
  output: string | null
  finish_reason?: string
  error?: string
  reached_model: boolean
}

async function replay(
  generate: typeof generateSite, NotReached: typeof ModelNotReachedError,
  record: ReturnType<typeof JSON.parse>, saved: RecordedCall[],
) {
  const calls = new Map<string, number>()
  let missing = 0
  const queues = Map.groupBy(saved, (row) => phase(row.request))
  const result = await generate({
    model: DEFAULT_MODEL,
    description: record.case.description,
    deadlineMs: 120_000,
    requestTimeoutMs: 90_000,
    minAttemptMs: 20_000,
    askGigaChat: async (_model, _prompt, request) => {
      const kind = phase(request)
      calls.set(kind, (calls.get(kind) ?? 0) + 1)
      const row = queues.get(kind)?.shift()
      if (!row) {
        missing++
        throw new NotReached('Архив не содержит ответ на этот этап', 'unavailable')
      }
      if (row.error) {
        if (!row.reached_model) throw new NotReached(row.error, 'unavailable')
        throw new Error(row.error)
      }
      return { text: row.output ?? '', finishReason: row.finish_reason ?? undefined }
    },
  })
  const { document, outcome, failureReason } = result
  const markdown = document && serializeDsl(document)
  const checked = inspectSite({
    ...record, documentFormat: 'dsl', document, markdown, outcome, failureReason, journal: undefined,
  })
  const facts = checked.checks.filter(({ kind }) => !['expert', 'http', 'outcome', 'failure-reason'].includes(kind))
  const privateMarkers = (record.case.privateMarkers ?? []).filter((marker: string) =>
    markdown?.toLowerCase().includes(marker.toLowerCase()))
  return {
    outcome, failureReason, calls: Object.fromEntries(calls), missing,
    fixes: [...new Set(result.attempts.flatMap((attempt) => attempt.document?.fixedCodes ?? []))],
    errors: document ? validateDocument(document).filter(({ severity }) => severity === 'error').length : null,
    roundTrip: Boolean(markdown && isDeepStrictEqual(parseDsl(markdown).document, JSON.parse(JSON.stringify(document)))),
    passed: facts.filter(({ result }) => result === 'pass').length,
    total: facts.length, privateMarkers, document,
  }
}

for (const run of ['ffab83b-markdown-pilot', 'ffab83b-markdown-pilot-v2', 'md-card-3-release']) {
  const folder = join(root, run, 'records')
  for (const file of readdirSync(folder).filter((name) => name.endsWith('.json')).sort()) {
    const record = JSON.parse(readFileSync(join(folder, file), 'utf8'))
    const saved: RecordedCall[] = record.journal.rows.filter(({ stage }: RecordedCall) => stage === 'model')
    const before = await replay(previous.generateSite, previous.ModelNotReachedError, record, saved)
    const after = await replay(generateSite, ModelNotReachedError, record, saved)
    const sameDocument = isDeepStrictEqual(JSON.parse(JSON.stringify(before.document)), JSON.parse(JSON.stringify(after.document)))
    const { document: _before, ...oldSummary } = before
    const { document: _after, ...newSummary } = after
    console.log(JSON.stringify({ run, id: record.id, sameDocument, before: oldSummary, after: newSummary }))
  }
}
