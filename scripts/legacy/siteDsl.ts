import { isDeepStrictEqual } from 'node:util'
import { block, directiveAttributes, leafFields, markdown as markdownParser, parseDsl, plain, serializeDsl, serializeSection } from '../../src/document/dsl.ts'
import { sectionSchema, storedDocumentSchema } from '../../src/document/schema/document.ts'
import { CONTACT_NAMES } from '../../src/document/schema/header.ts'
import { parseMarkdown } from './parser.ts'
import { parseDsl as parseYamlDsl } from './yamlDsl.ts'

// Преобразуем только изменённые директивы. Свободный Markdown и остальные секции копируем по диапазонам.
function convertPreviousMarkdown(source: string) {
  const root = markdownParser.parse(source).children
  const head = root[0]
  if (head?.type !== 'containerDirective' || head.name !== 'header' ||
    head.children[0]?.type !== 'heading' || head.children[0].depth !== 1) return
  const replacements = root.flatMap((node) => {
    if (node.type === 'leafDirective' && (node.name === 'map' || node.name === 'contacts')) {
      const { start, end } = node.position!
      const attributes = leafFields(source, node, true, node.name === 'map' ? ['address'] : [])
      const model = sectionSchema.parse({ type: node.name, title: plain(node.children), ...attributes })
      return [{ start: start.offset!, end: end.offset!, converted: serializeSection(model) }]
    }
    if (node.type !== 'containerDirective') return []
    const { start, end } = node.position!
    let converted: string
    if (node.name === 'header') {
      const { attributes: { phone, ...fields }, nodes, body } = block(source, node)
      const channels = nodes.filter((child) => child.type === 'leafDirective' && child.name === 'contacts')
      if (!channels.length && phone === undefined) return []
      if (channels.length > 1 || nodes.some((child) => child.type === 'leafDirective' && child.name === 'channels')) {
        throw new Error('В шапке повторены контактные реквизиты.')
      }
      const old = channels[0]
      const contacts = old ? leafFields(source, old, false, [...CONTACT_NAMES, 'primary']) : undefined
      const empty = phone !== undefined && contacts && !Object.keys(contacts).length
      const line = `::channels${directiveAttributes({ phone, ...contacts, empty: empty ? 'true' : undefined })}`
      const offset = source.indexOf('\n', start.offset!) + 1
      const fence = /^:+/.exec(source.slice(start.offset, end.offset))![0]
      const next = old
        ? body.slice(0, old.position!.start.offset! - offset) + line + body.slice(old.position!.end.offset! - offset)
        : body + '\n\n' + line
      converted = `${fence}header${directiveAttributes(fields)}\n${next}${next.endsWith('\r') ? '\r\n' : '\n'}${fence}`
    } else {
      const type = node.name
      if (type !== 'cards' && type !== 'accordion' && type !== 'reviews') return []
      const { nodes, title } = block(source, node, [])
      if (!nodes.some((item) => item.type === 'containerDirective')) {
        if (type !== 'cards') return []
        return nodes.flatMap((item) => {
          if (item.type !== 'leafDirective' || item.name !== 'card') return []
          const { start, end } = item.position!
          const [link] = item.children
          if (!source.slice(start.offset, end.offset).startsWith('::card[[') ||
            link?.type !== 'link' || item.children.length !== 1 || link.title != null) return []
          const fields = leafFields(source, item, true, ['icon', 'tags'])
          const model = sectionSchema.parse({ type: 'cards', title, items: [{ ...fields, title: plain(link.children), url: link.url }] })
          const [, converted] = serializeSection(model).split('\n')
          return [{ start: start.offset!, end: end.offset!, converted }]
        })
      }
      const expected = type === 'cards' ? 'card' : type === 'accordion' ? 'question' : 'review'
      const items = nodes.map((item) => {
        if (item.type !== 'containerDirective' || item.name !== expected) throw new Error(`Ожидается прежний элемент :::${expected}.`)
        const entry = block(source, item, type === 'cards' ? ['url', 'icon', 'tags', 'description'] :
          type === 'reviews' ? ['author', 'rating', 'date'] : [])
        if (type === 'reviews') {
          if (entry.title !== undefined) throw new Error('У :::review не должно быть заголовка.')
          return { ...entry.attributes, text: entry.body }
        }
        if (type === 'accordion') return { title: entry.title, content: entry.body }
        if (entry.body && Object.hasOwn(entry.attributes, 'description')) throw new Error('Описание карточки указано дважды.')
        return { ...entry.attributes, title: entry.title, ...(entry.body ? { description: entry.body } : {}) }
      })
      const model = sectionSchema.parse({ type, title, items })
      converted = serializeSection(model)
      if (!isDeepStrictEqual(parseDsl(':::header\n# Проверка\n:::\n\n' + converted).document.sections[0], model)) {
        throw new Error('Преобразование изменило данные секции.')
      }
    }
    return [{ start: start.offset!, end: end.offset!, converted }]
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
        // Прежний Markdown конвертируется перед обработкой архивного YAML.
      }
      const converted = convertPreviousMarkdown(dsl)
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
