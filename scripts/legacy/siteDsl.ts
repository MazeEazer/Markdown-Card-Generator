import { isDeepStrictEqual } from 'node:util'
import { block, markdown as markdownParser, parseDsl, serializeDsl, serializeSection } from '../../src/document/dsl.ts'
import { sectionSchema, storedDocumentSchema } from '../../src/document/schema/document.ts'
import { parseMarkdown } from './parser.ts'
import { parseDsl as parseYamlDsl } from './yamlDsl.ts'

function convertNestedReviews(source: string) {
  const replacements = markdownParser.parse(source).children.flatMap((section) => {
    if (section.type !== 'containerDirective' || section.name !== 'reviews') return []
    const { nodes, title } = block(source, section, [])
    if (!nodes.some((item) => item.type === 'containerDirective' && item.name === 'review')) return []
    const items = nodes.map((item) => {
      if (item.type !== 'containerDirective' || item.name !== 'review') throw new Error('В старой секции ожидаются блоки :::review.')
      const entry = block(source, item, ['author', 'rating', 'date'])
      if (entry.title !== undefined) throw new Error('У :::review не должно быть заголовка.')
      return { ...entry.attributes, text: entry.body }
    })
    const model = sectionSchema.parse({ type: 'reviews', title, items })
    const converted = serializeSection(model)
    if (!isDeepStrictEqual(parseDsl(':::header\n# Проверка\n:::\n\n' + converted).document.sections[0], model)) {
      throw new Error('Преобразование изменило данные отзывов.')
    }
    return [{ start: section.position!.start.offset!, end: section.position!.end.offset!, converted }]
  })
  if (!replacements.length) return
  const converted = replacements.reverse().reduce((text, { start, end, converted }) =>
    text.slice(0, start) + converted + text.slice(end), source)
  parseDsl(converted)
  return converted
}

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
        // В исходниках предыдущей версии отзывы могли иметь отдельные ограды.
      }
      const converted = convertNestedReviews(dsl)
      if (converted !== undefined) return converted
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
