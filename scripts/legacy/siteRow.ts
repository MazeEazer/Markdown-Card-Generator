import { createHash } from 'node:crypto'
import { storedDocumentSchema } from '../../src/document/schema/document.ts'
import { parseMarkdown } from './parser.ts'

export function convertSiteRow(row: { id?: unknown; markdown?: unknown }) {
  const { id, markdown } = row
  if (typeof id !== 'string' || !/^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i.test(id)) {
    throw new Error('Некорректный ID')
  }
  if (typeof markdown !== 'string') throw new Error('Отсутствует исходный Markdown')
  return {
    id,
    source_hash: createHash('md5').update(markdown).digest('hex'),
    document: storedDocumentSchema.parse(parseMarkdown(markdown)),
  }
}
