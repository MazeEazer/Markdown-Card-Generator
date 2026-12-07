import { parseDsl, serializeDsl } from '../../src/document/dsl.ts'
import { storedDocumentSchema } from '../../src/document/schema/document.ts'
import { parseMarkdown } from './parser.ts'

export function convertStoredDsl({ dsl, document, markdown }: {
  dsl: string | null
  document: unknown
  markdown: string | null
}): string | null {
  if (dsl !== null) {
    const converted = dsl.replace(/^\uFEFF?---[ \t]*\r?\n([\s\S]*?)\r?\n---[ \t]*(?=\r?\n|$)/, (_, body: string) => {
      let size = 3
      for (const [, run] of body.matchAll(/^ {0,3}(:{3,})/gm)) size = Math.max(size, run.length + 1)
      const fence = ':'.repeat(size)
      return `${fence}header\n${body}\n${fence}`
    })
    parseDsl(converted)
    return converted
  }
  if (document !== null && document !== undefined) return serializeDsl(storedDocumentSchema.parse(document))
  return markdown === null ? null : serializeDsl(parseMarkdown(markdown))
}
