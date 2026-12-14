// Исторический скрипт старой архитектуры: использует удалённые cleanDocument и
// normalizeModelDsl. В текущей ветке не запускается; воспроизводится из
// отдельного checkout коммита a64a2fa.
// Офлайн-проверка нового декодера на сохранённых первых ответах GigaChat.
// Никаких сетевых запросов: нормализация, точечное понижение сломанных
// секций до text и повторный разбор. Результат пишется в отдельный каталог,
// чтобы quality-fact-audit.py сравнил его с фактическим итогом генерации.
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { downgradeInvalidSections, inspectDsl } from '../src/document/generation/blocks.ts'
import { cleanDocument } from '../src/document/generation/cleanDocument.ts'
import { decodeModelDsl } from '../src/document/generation/decode.ts'
import { normalizeModelDsl } from '../src/document/generation/normalize.ts'

const base = 'experiments/results/quality-generation-2026-12-08'
const dest = join(base, 'offline')
mkdirSync(dest, { recursive: true })

const files = readdirSync(base).filter((file) =>
  file.endsWith('.json') && file.includes('__') && !file.startsWith('http-') && file !== 'budget.json')
const summary: Record<string, { total: number; valid: number; recovered: number; failed: number }> = {}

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
    const repairable = inspectDsl(source)
    const downgraded = repairable ? downgradeInvalidSections(source, repairable.invalid, description) : null
    if (downgraded) {
      source = downgraded.source
      decoded = decodeModelDsl(source, description, 'stop')
      outcome = 'recovered'
    }
  }
  if (!decoded.ok) {
    outcome = 'failed'
  } else {
    // Как в prepareDocument: щадящая очистка возвращает подтверждённые
    // удобства и предложения, не попавшие в схему.
    cleanDocument(decoded.document, description, decoded.fixedCodes)
  }

  writeFileSync(join(dest, file), JSON.stringify({
    config: saved.config,
    case: saved.case,
    outcome,
    document: decoded.ok ? decoded.document : null,
    offline: {
      fixedCodes: decoded.ok ? decoded.fixedCodes : [],
      diagnostics: decoded.ok ? [] : decoded.diagnostics.map(({ code, message }) => ({ code, message })),
    },
  }, null, 2))

  const stats = summary[config] ??= { total: 0, valid: 0, recovered: 0, failed: 0 }
  stats.total++
  stats[outcome as 'valid' | 'recovered' | 'failed']++
}

console.log(JSON.stringify(summary, null, 2))
