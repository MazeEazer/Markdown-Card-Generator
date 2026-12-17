import { isDeepStrictEqual } from 'node:util'
import { parseDsl, serializeDsl } from '../../src/document/dsl.ts'
import { storedDocumentSchema } from '../../src/document/schema/document.ts'
import { parseMarkdown } from './parser.ts'
import { parseDsl as parseYamlDsl } from './yamlDsl.ts'

export function convertStoredDsl({ dsl, document, markdown, sourceFormat }: {
  dsl: string | null
  document: unknown
  markdown: string | null
  sourceFormat?: 'yaml-dsl'
}): string | null {
  if (dsl !== null) {
    if (sourceFormat !== 'yaml-dsl') {
      try {
        parseDsl(dsl)
        return dsl
      } catch {
        // Исторические копии могут содержать YAML внутри тех же директив.
      }
    }
    const legacy = dsl.replace(/^\uFEFF?---[ \t]*\r?\n([\s\S]*?)\r?\n---[ \t]*(?=\r?\n|$)/, (_, body: string) => {
      let size = 3
      for (const [, run] of body.matchAll(/^ {0,3}(:{3,})/gm)) size = Math.max(size, run.length + 1)
      const fence = ':'.repeat(size)
      return `${fence}header\n${body}\n${fence}`
    })
    const original = parseYamlDsl(legacy).document
    const converted = serializeDsl(original)
    if (!isDeepStrictEqual(parseDsl(converted).document, original)) throw new Error('Преобразование изменило данные сайта.')
    return converted
  }
  if (document !== null && document !== undefined) return serializeDsl(storedDocumentSchema.parse(document))
  return markdown === null ? null : serializeDsl(parseMarkdown(markdown))
}
