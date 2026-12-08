// Проверка итоговых документов A/B: валидация после обработки и round-trip
// сериализованного DSL обратно в документ. Не меняет результаты эксперимента.
import { join, resolve } from 'node:path'
import { parseArgs } from 'node:util'
import { documentSchema, type DocumentJson } from '../src/document/schema/document.ts'
import { validateDocument, validateGeneratedStructure } from '../src/document/validate.ts'
import { parseDsl, serializeDsl } from '../src/document/dsl.ts'
import { parseTypedDsl, serializeTypedDsl } from '../src/document/typedDsl.ts'

const { values } = parseArgs({
  args: Deno.args,
  options: { out: { type: 'string', default: 'experiments/results/typed-headings-ab-2026-12-08' } },
})
const out = resolve(values.out!)

function canonical(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonical)
  if (!value || typeof value !== 'object') return value
  return Object.fromEntries(Object.keys(value as Record<string, unknown>).sort().map((key) => [key, canonical((value as Record<string, unknown>)[key])]))
}

function differences(a: unknown, b: unknown, path = ''): string[] {
  if (JSON.stringify(canonical(a)) === JSON.stringify(canonical(b))) return []
  if (!a || !b || typeof a !== 'object' || typeof b !== 'object') return [`${path || '/'}: ${JSON.stringify(a)} != ${JSON.stringify(b)}`]
  const left = a as Record<string, unknown>
  const right = b as Record<string, unknown>
  const keys = [...new Set([...Object.keys(left), ...Object.keys(right)])]
  return keys.flatMap((key) => differences(left[key], right[key], path ? `${path}.${key}` : key))
}

const cases = JSON.parse(Deno.readTextFileSync('experiments/quality-generation-cases.json')) as { id: string }[]
const result: Record<string, unknown>[] = []
for (const arm of ['current', 'typed'] as const) {
  for (const item of cases) {
    const path = join(out, `${arm}__${item.id}.json`)
    const run = JSON.parse(Deno.readTextFileSync(path))
    const document = run.document as DocumentJson
    const parsed = documentSchema.safeParse(document)
    const diagnostics = parsed.success ? [...validateGeneratedStructure(parsed.data), ...validateDocument(parsed.data)] : []
    const errors = diagnostics.filter(({ severity }) => severity === 'error')
    let roundTrip: { ok: boolean; error?: string; differences?: string[] } | null = null
    if (parsed.success) {
      try {
        const source = arm === 'current' ? serializeDsl(parsed.data) : serializeTypedDsl(parsed.data)
        const reparsed = arm === 'current' ? parseDsl(source) : parseTypedDsl(source)
        const diff = differences(parsed.data, reparsed.document)
        roundTrip = diff.length ? { ok: false, differences: diff.slice(0, 12) } : { ok: true }
      } catch (error) {
        roundTrip = { ok: false, error: error instanceof Error ? error.message : String(error) }
      }
    }
    result.push({
      arm,
      case: item.id,
      outcome: run.outcome,
      schemaOk: parsed.success,
      errors: errors.map(({ code, message }) => ({ code, message })),
      warnings: diagnostics.filter(({ severity }) => severity === 'warning').map(({ code }) => code),
      sections: document.sections.map(({ type }) => type),
      roundTrip,
    })
  }
}
Deno.writeTextFileSync(join(out, 'final-validation.json'), JSON.stringify(result, null, 2) + '\n')
for (const row of result) {
  console.log(`${row.arm}/${row.case} schema=${row.schemaOk} errors=${row.errors.length} roundTrip=${row.roundTrip?.ok}`)
  for (const error of row.errors) console.log(`   ERR ${error.code}: ${error.message}`)
  if (row.roundTrip && !row.roundTrip.ok) console.log('   RT', JSON.stringify(row.roundTrip).slice(0, 800))
}
