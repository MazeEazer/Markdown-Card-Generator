import { readFileSync, writeFileSync } from 'node:fs'
import { convertStoredDsl } from './legacy/siteDsl.ts'

const [input, output, mode] = process.argv.slice(2)
if (!input || !output) throw new Error('node scripts/migrate-yaml-dsl.mts sites.json sites-markdown.json [--previous-markdown]')
const rows: unknown = JSON.parse(readFileSync(input, 'utf8'))
if (!Array.isArray(rows)) throw new Error('Ожидается массив строк с полями id и dsl.')

const ids = new Set<string>()
const migrated = rows.map((row, index) => {
  try {
    const { id, dsl } = row
    if (typeof id !== 'string' || !id || ids.has(id) || typeof dsl !== 'string') throw new Error()
    ids.add(id)
    return { id, old_dsl: dsl, dsl: convertStoredDsl({ dsl, document: null, markdown: null, sourceFormat: mode === '--previous-markdown' || mode === '--nested-reviews' ? undefined : 'yaml-dsl' }) }
  } catch {
    throw new Error('Не удалось проверить документ в строке ' + (index + 1) + '.')
  }
})
writeFileSync(output, JSON.stringify(migrated, null, 2) + '\n', { flag: 'wx', mode: 0o600 })
console.log('Проверено документов:', migrated.length)
