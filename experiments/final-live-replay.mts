// Повтор сырых ответов финального живого прогона через текущий продукт-пайплайн.
// Сеть не используется: каждый запрос получает следующий сохранённый ответ.
// Нужен, чтобы проверить исправления, сделанные после живого прогона (дата отзыва,
// ложное предупреждение contact-link, дубль подписи удобства), на тех же ответах.
// Запуск: node experiments/final-live-replay.mts
import { mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { DEFAULT_MODEL, generateSite } from '../src/document/generation/generate.ts'
import { parseDsl, serializeDsl } from '../src/document/dsl.ts'
import { validateDocument } from '../src/document/validate.ts'

const OUT = 'experiments/results/final-live-2026-12-08'
const REPLAY = join(OUT, 'replay')
mkdirSync(join(REPLAY, 'cases'), { recursive: true })

function requestKind(request: string): 'first' | 'block-repair' | 'repair' {
  if (request.includes('Исправь только перечисленные блоки')) return 'block-repair'
  if (request.includes('Твой ответ:')) return 'repair'
  return 'first'
}

function rawText(call: { rawFile: string }): string {
  const saved = JSON.parse(readFileSync(join(OUT, call.rawFile), 'utf8'))
  return JSON.parse(saved.raw).choices[0].message.content
}

const files = readdirSync(join(OUT, 'cases')).filter((name) => name.endsWith('.json')).sort()
const rows = []
for (const file of files) {
  const original = JSON.parse(readFileSync(join(OUT, 'cases', file), 'utf8'))
  const replies = original.calls.map(rawText)
  const calls = []
  let next = 0
  const result = await generateSite({
    format: 'dsl',
    description: original.case.description,
    model: DEFAULT_MODEL,
    deadlineMs: 600_000,
    askGigaChat: async (_model, _system, request) => {
      const kind = requestKind(request)
      const text = replies[next] ?? ''
      calls.push({ index: next + 1, kind, chars: text.length })
      next++
      return { text }
    },
  })
  const document = result.document
  const diagnostics = document ? validateDocument(document) : []
  const dsl = document ? serializeDsl(document) : ''
  const reparsedDsl = document ? serializeDsl(parseDsl(dsl).document) : ''
  const replay = {
    ...original,
    replayOf: original.outcome,
    wallMs: original.wallMs,
    calls: original.calls,
    outcome: result.outcome,
    failureReason: result.failureReason,
    document,
    dsl,
    roundTripOk: Boolean(document) && reparsedDsl === dsl,
    roundTripError: null,
    diagnostics,
    attempts: result.attempts.map((attempt) => ({
      reachedModel: attempt.reachedModel,
      latencyMs: attempt.latencyMs,
      error: attempt.error,
      decode: attempt.decodeDiagnostics,
      fixedCodes: attempt.document?.fixedCodes,
    })),
    replayCalls: calls,
  }
  writeFileSync(join(REPLAY, 'cases', file), JSON.stringify(replay, null, 2) + '\n')
  rows.push({
    case: original.case.id,
    outcome: result.outcome,
    old: original.outcome,
    calls: calls.length,
    warnings: diagnostics.filter(({ severity }) => severity === 'warning').map(({ code }) => code),
    errors: diagnostics.filter(({ severity }) => severity === 'error').length,
    fixed: result.attempts.at(-1)?.document?.fixedCodes ?? [],
  })
}

const summary = JSON.parse(readFileSync(join(OUT, 'summary.json'), 'utf8'))
summary.replay = {
  note: 'Повтор тех же сырых ответов после исправлений даты отзыва, contact-link и подписи удобства.',
  cases: rows.length,
}
writeFileSync(join(REPLAY, 'summary.json'), JSON.stringify(summary, null, 2) + '\n')

console.log('case          old -> new       calls errors warnings fixed')
for (const row of rows) {
  console.log(`${row.case.padEnd(13)} ${row.old} -> ${row.outcome} ${String(row.calls).padStart(5)} ` +
    `${String(row.errors).padStart(6)} ${(row.warnings.join(',') || '-').padEnd(14)} ${row.fixed.join(',') || '-'}`)
}
