// Офлайн-проверка представления: берём архивные ответы, доводим их текущим
// конвейером до DocumentJson, переписываем в типизированные заголовки и
// разбираем обратно. Сети нет. Результат кладём рядом с offline/, чтобы
// quality-fact-audit.py сравнил текст той же моделью фактов.
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { downgradeInvalidSections, inspectDsl } from '../src/document/generation/blocks.ts'
import { cleanDocument } from '../src/document/generation/cleanDocument.ts'
import { decodeModelDsl } from '../src/document/generation/decode.ts'
import { normalizeModelDsl } from '../src/document/generation/normalize.ts'
import { parseTypedDsl, serializeTypedDsl } from '../src/document/typedDsl.ts'
import { validateDocument } from '../src/document/validate.ts'

const base = 'experiments/results/quality-generation-2026-12-08'
const dest = join(base, 'typed-offline')
mkdirSync(dest, { recursive: true })

const files = readdirSync(base).filter((file) =>
  file.endsWith('.json') && file.includes('__') && !file.startsWith('http-') && file !== 'budget.json')
const summary: Record<string, { total: number; equal: number; different: number; failed: number }> = {}
const differences: { file: string; path: string; before: unknown; after: unknown }[] = []

function diff(before: unknown, after: unknown, path = ''): void {
  if (JSON.stringify(before) === JSON.stringify(after)) return
  if (before && after && typeof before === 'object' && typeof after === 'object' &&
    !Array.isArray(before) && !Array.isArray(after)) {
    const keys = new Set([...Object.keys(before), ...Object.keys(after)])
    for (const key of keys) diff((before as Record<string, unknown>)[key], (after as Record<string, unknown>)[key], `${path}.${key}`)
    return
  }
  differences.push({ file: '', path, before, after })
}

for (const file of files) {
  const saved = JSON.parse(readFileSync(join(base, file), 'utf8'))
  const config = saved.config?.id
  if (!config?.startsWith('dsl_')) continue
  const first = saved.attempts?.[0]
  const text = first?.reply?.text
  if (!text || first.reply.finishReason === 'length') continue

  const description = saved.case.description
  let source = normalizeModelDsl(text)?.source ?? text
  let decoded = decodeModelDsl(source, description, 'stop')
  let outcome = 'valid'
  if (!decoded.ok) {
    const { invalid } = inspectDsl(source)
    const downgraded = invalid.length ? downgradeInvalidSections(source, invalid) : null
    if (downgraded) {
      source = downgraded.source
      decoded = decodeModelDsl(source, description, 'stop')
      outcome = 'recovered'
    }
  }
  if (!decoded.ok) outcome = 'failed'
  else {
    cleanDocument(decoded.document, description, decoded.fixedCodes, true, {
      mode: 'gentle', legacyPlaceholders: false, decodedText: decoded.decodedText,
    })
  }

  const stats = summary[config] ??= { total: 0, equal: 0, different: 0, failed: 0 }
  stats.total++
  if (!decoded.ok) {
    stats.failed++
    writeFileSync(join(dest, file), JSON.stringify({ config: saved.config, case: saved.case, outcome: 'failed', document: null }, null, 2))
    continue
  }

  const before = JSON.parse(JSON.stringify(decoded.document))
  let typed: string | null = null
  let restored = before
  let error: string | null = null
  try {
    typed = serializeTypedDsl(decoded.document)
    restored = parseTypedDsl(typed).document
  } catch (problem) {
    error = (problem as Error).message
  }
  const equal = error === null && JSON.stringify(restored) === JSON.stringify(before)
  if (!equal) {
    stats.different++
    differences.length = 0
    diff(before, restored)
    if (error) differences.push({ file, path: 'parse', before: null, after: error })
  } else stats.equal++

  const diagnostics = validateDocument(restored)
  writeFileSync(join(dest, file), JSON.stringify({
    config: saved.config,
    case: saved.case,
    outcome: equal ? outcome : 'failed',
    document: restored,
    format: 'typed-headings',
    typed: {
      equal,
      error,
      diagnostics: diagnostics.map(({ severity, code, message, field, section }) => ({ severity, code, message, field, section })),
      differences: differences.splice(0),
    },
  }, null, 2))
}

console.log(JSON.stringify(summary, null, 2))
