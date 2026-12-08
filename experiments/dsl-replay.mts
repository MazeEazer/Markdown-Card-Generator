// Повтор сохранённых сырых ответов A/B через текущий продукт-пайплайн.
// Сеть не используется: каждый запрос получает следующий сохранённый ответ.
// Запуск: node experiments/dsl-replay.mts [--out DIR]
import { mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { parseArgs } from 'node:util'
import { DEFAULT_MODEL, generateSite } from '../src/document/generation/generate.ts'
import { serializeDsl } from '../src/document/dsl.ts'
import { validateDocument } from '../src/document/validate.ts'

const { values } = parseArgs({
  options: { out: { type: 'string', default: 'experiments/results/typed-headings-ab-2026-12-08' } },
})
const out = resolve(values.out)
const replayDir = join(out, 'replay')
mkdirSync(replayDir, { recursive: true })

type Reply = { text: string; finishReason?: string }
type SavedRun = {
  case: { id: string; description: string }
  first: { reply?: Reply }
  repair?: { reply?: Reply }
  outcome: string
  document: unknown
  finalDiagnostics?: unknown[]
  fixedCodes?: string[]
}

function requestKind(request: string): 'first' | 'block-repair' | 'repair' {
  if (request.includes('Исправь только перечисленные блоки')) return 'block-repair'
  if (request.includes('Твой ответ:')) return 'repair'
  return 'first'
}

const cases = readdirSync(out)
  .filter((name) => /^current__.+\.json$/.test(name))
  .sort()

const rows = []
for (const file of cases) {
  const run = JSON.parse(readFileSync(join(out, file), 'utf8')) as SavedRun
  const caseId = run.case.id
  const replies: Reply[] = [run.first.reply, run.repair?.reply].filter((reply): reply is Reply => Boolean(reply?.text))
  const calls: { index: number; kind: string; reply: number; chars: number }[] = []
  let next = 0
  const result = await generateSite({
    format: 'dsl',
    description: run.case.description,
    model: DEFAULT_MODEL,
    deadlineMs: 600_000,
    askGigaChat: async (_model, _system, request) => {
      const kind = requestKind(request)
      const reply = replies[next]?.text ?? ''
      calls.push({ index: next + 1, kind, reply: next + 1, chars: reply.length })
      next++
      return { text: reply }
    },
  })
  const document = result.document
  const diagnostics = document ? validateDocument(document) : []
  const replay = {
    arm: 'replay',
    case: run.case,
    outcome: result.outcome,
    failureReason: result.failureReason,
    oldOutcome: run.outcome,
    oldFixedCodes: run.fixedCodes ?? [],
    fixedCodes: result.attempts.at(-1)?.document?.fixedCodes ?? [],
    calls,
    attempts: result.attempts.map((attempt) => ({
      reachedModel: attempt.reachedModel,
      latencyMs: attempt.latencyMs,
      error: attempt.error,
      decode: attempt.decodeDiagnostics,
      fixedCodes: attempt.document?.fixedCodes,
    })),
    finalDiagnostics: diagnostics,
    document,
    source: document ? serializeDsl(document) : '',
    oldDocument: run.document,
  }
  writeFileSync(join(replayDir, `replay__${caseId}.json`), JSON.stringify(replay, null, 2) + '\n')
  rows.push({ case: caseId, outcome: result.outcome, old: run.outcome, calls: calls.length,
    fixed: replay.fixedCodes, errors: diagnostics.filter(({ severity }) => severity === 'error').length })
}

console.log('case          old -> new       calls errors fixed')
for (const row of rows) {
  console.log(`${row.case.padEnd(13)} ${row.old} -> ${row.outcome} ${String(row.calls).padStart(5)} ${String(row.errors).padStart(6)} ${row.fixed.join(',') || '-'}`)
}
