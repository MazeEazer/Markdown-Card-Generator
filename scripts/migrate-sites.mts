// Offline conversion. Input is a JSON array with id and markdown from the same database snapshot.
import { readFileSync, writeFileSync } from 'node:fs'
import { convertSiteRow } from './legacy/siteRow.ts'

const [input, output] = process.argv.slice(2)
if (!input || !output) throw new Error('node scripts/migrate-sites.mts sites.json sites-document.csv')

const rows: unknown = JSON.parse(readFileSync(input, 'utf8'))
if (!Array.isArray(rows)) throw new Error('Ожидается массив записей sites.')
const csv = (value: string) => '"' + value.replaceAll('"', '""') + '"'
const ids = new Set<string>()
const errors: string[] = []
const lines: string[] = []
for (const row of rows) {
  const id = row?.id
  try {
    const { id, source_hash, document } = convertSiteRow(row)
    if (ids.has(id.toLowerCase())) throw new Error('Повторяющийся ID')
    ids.add(id.toLowerCase())
    lines.push([id, source_hash, JSON.stringify(document)].map(csv).join(','))
  } catch (error) {
    // Выводим ID и причину. Исходные данные остаются в закрытом снимке.
    errors.push(`${String(id)}: ${error instanceof Error ? error.message : String(error)}`)
  }
}
if (errors.length) {
  console.error(errors.join('\n'))
  process.exitCode = 1
} else {
  writeFileSync(output, lines.join('\n') + (lines.length ? '\n' : ''), { mode: 0o600, flag: 'wx' })
  console.log(`Подготовлено документов: ${lines.length}`)
}
