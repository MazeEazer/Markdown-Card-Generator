// Offline conversion. Input is a JSON array with id and markdown from the same database snapshot.
import { createHash } from 'node:crypto'
import { readFileSync, writeFileSync } from 'node:fs'
import { parseMarkdown } from './legacy/parser.ts'
import { storedDocumentSchema } from '../src/document/schema/document.ts'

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
    if (typeof id !== 'string' || !/^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i.test(id) || ids.has(id.toLowerCase())) {
      throw new Error('Некорректный или повторяющийся ID')
    }
    ids.add(id.toLowerCase())
    if (typeof row.markdown !== 'string') throw new Error('Отсутствует исходный Markdown')
    const document = storedDocumentSchema.parse(parseMarkdown(row.markdown))
    const fingerprint = createHash('md5').update(row.markdown).digest('hex')
    lines.push([id, fingerprint, JSON.stringify(document)].map(csv).join(','))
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
