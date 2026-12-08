// Reads a private JSON export from stdin. Writes the cutover SQL to stdout. No DB connections.
import { readFileSync } from 'node:fs'
import { parseDsl } from '../src/document/dsl.ts'
import { validateDocument } from '../src/document/validate.ts'
import { convertStoredDsl } from './legacy/siteDsl.ts'

try {
  const snapshot: unknown = JSON.parse(readFileSync(0, 'utf8'))
  if (!Array.isArray(snapshot)) throw new Error('Ожидался JSON-массив экспортированных сайтов.')
  const ids = new Set<string>()
  const stage = snapshot.map((site, index) => {
    try {
      const { id, dsl, document, markdown } = site
      if (typeof id !== 'string' || !/^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(id) || ids.has(id) ||
          !(dsl === null || typeof dsl === 'string') || !(markdown === null || typeof markdown === 'string') ||
          document === undefined) throw new Error()
      ids.add(id)
      const converted = convertStoredDsl({ dsl, document, markdown })
      if (!converted || validateDocument(parseDsl(converted).document).some(({ severity }) => severity === 'error')) {
        throw new Error()
      }
      return { id, old_dsl: dsl, old_document: document, old_markdown: markdown, dsl: converted }
    } catch {
      throw new Error('Ошибка проверки сайта в строке ' + (index + 1) + '.')
    }
  })
  const payload = Buffer.from(JSON.stringify(stage)).toString('base64')
  const insert = `
INSERT INTO mdcard_site_stage
SELECT id, old_dsl, old_document, old_markdown, dsl
FROM jsonb_to_recordset(convert_from(decode('${payload}', 'base64'), 'UTF8')::jsonb)
    AS x(id uuid, old_dsl text, old_document jsonb, old_markdown text, dsl text);`
  const template = readFileSync(new URL('./db-simplification-cutover.sql', import.meta.url), 'utf8')
  process.stdout.write(template.replace('-- SITE_STAGE_INPUT', () => insert))
} catch (error) {
  const message = error instanceof Error ? error.message : ''
  console.error(message.startsWith('Ошибка проверки') || message.startsWith('Ожидался')
    ? message : 'Не удалось прочитать экспорт или подготовить SQL.')
  process.exitCode = 1
}
