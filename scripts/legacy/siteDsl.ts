import { isDeepStrictEqual } from 'node:util'
import { block, directiveAttributes, leafFields, markdown as markdownParser, parseDsl, plain, sectionFields, serializeDsl, serializeHeader, serializeSection } from '../../src/document/dsl.ts'
import type { DocumentJson, SectionJson } from '../../src/document/schema/document.ts'
import { validateDocument } from '../../src/document/validate.ts'
import { headerSchema, sectionSchema, storedDocumentSchema, type DocumentJson as LegacyDocument } from './schema.ts'
import { BUSINESSES, CONTACT_NAMES } from '../../src/document/schema/header.ts'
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
    if (node.type !== 'containerDirective' || node.name === 'header') return []
    const { start, end } = node.position!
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
    const converted = serializeSection(model)
    if (!isDeepStrictEqual(parseDsl(':::header\n# Проверка\n:::\n\n' + converted).document.sections[0], model)) {
      throw new Error('Преобразование изменило данные секции.')
    }
    return [{ start: start.offset!, end: end.offset!, converted }]
  })
  if (!replacements.length) return
  const converted = replacements.reverse().reduce((text, { start, end, converted }) =>
    text.slice(0, start) + converted + text.slice(end), source)
  return converted
}

// Разрешение старых адресов применяется только к сохранённым данным при переносе.
function migrateDocument({ location, business, phone, address, city, currency: _, contacts, sections, ...header }: LegacyDocument): DocumentJson {
  const clean = (value?: string) => value?.trim().toLowerCase()
  const geoCity = clean(location) === clean(city) ? undefined : city?.trim()
  const street = address?.trim()
  const hasCity = street?.split(',').some((part) => clean(part) === clean(geoCity))
  const contactAddress = [hasCity ? undefined : geoCity, street].filter(Boolean).join(', ')
  const locations = new Set<string>()
  const migrated: SectionJson[] = []
  let contactPosition: number | undefined
  let contactTitle = 'Контакты'
  for (const section of sections) {
    if (section.type === 'contacts') {
      if (contactPosition === undefined) {
        contactPosition = migrated.length
        contactTitle = section.title
      }
    } else if (section.type === 'map') {
      const point = (section.address ?? address)?.trim()
      if (!point) continue
      const town = city?.trim()
      const full = town && !point.toLowerCase().includes(town.toLowerCase()) ? `${town}, ${point}` : point
      if (locations.has(full.toLowerCase())) continue
      locations.add(full.toLowerCase())
      migrated.push(full === section.address ? section as Extract<SectionJson, { type: 'map' }> : { ...section, address: full })
    } else migrated.push(section)
  }
  const geography = [...new Set([location?.trim(), contactAddress])]
    .filter((value): value is string => Boolean(value && !locations.has(value.toLowerCase()) && !(locations.size && clean(value) === clean(city))))
  const { primary: _primary, ...channels } = contacts ?? {}
  const values = Object.fromEntries(Object.entries({ phone, ...channels }).filter(([, value]) => value !== undefined))
  const extra: SectionJson[] = []
  if (geography.length) extra.push({ type: 'text', title: 'Местоположение',
    content: geography.map((value) => value.replace(/[&<>{}\\[\]`*_|~#]/g, (char) => `&#${char.charCodeAt(0)};`)).join('\n\n') })
  if (Object.values(values).some((value) => value?.trim())) {
    extra.push({ type: 'contacts', title: contactTitle, ...values })
  }
  migrated.splice(contactPosition ?? migrated.length, 0, ...extra)

  // Сохраняем видимую подпись старой категории без вывода категории в новой модели.
  if (business && business !== 'other') {
    const labels = BUSINESSES[business].split(', ')
    const words = (value = '') => value.toLowerCase().match(/[\p{L}\p{N}]+/gu)?.join(' ') ?? ''
    if (![header.name, header.title].some((value) => labels.some((label) => ` ${words(value)} `.includes(` ${words(label)} `)))) {
      header.title = [header.title, labels[0]].filter(Boolean).join(' · ')
    }
  }
  if (!header.title) delete header.title
  if (!header.links?.length) delete header.links
  return { ...header, sections: migrated }
}

function migrateMarkdown(source: string): string | undefined {
  const [head, ...nodes] = markdownParser.parse(source).children
  if (head?.type !== 'containerDirective' || head.name !== 'header' || head.children[0]?.type !== 'heading') return
  const raw = (node: { position?: typeof head.position }) => source.slice(node.position!.start.offset, node.position!.end.offset)
  const { title: label, attributes, nodes: body } = block(source, head)
  if (label !== undefined) throw new Error('В заголовке старой шапки ожидался H1.')
  const { theme, accent, avatar, title, phone, ...legacy } = attributes
  const channelNodes = body.filter((node) => node.type === 'leafDirective' && ['channels', 'contacts'].includes(node.name))
  if (channelNodes.length > 1) throw new Error('В шапке повторены контактные реквизиты.')
  const channel = channelNodes[0]
  const { phone: channelPhone, empty, ...contacts } = channel?.type === 'leafDirective'
    ? leafFields(source, channel, false, ['phone', 'empty', 'primary', ...CONTACT_NAMES]) : {}
  if ((phone !== undefined && channelPhone !== undefined) ||
    (empty !== undefined && (empty !== 'true' || channelPhone === undefined || Object.keys(contacts).length))) {
    throw new Error('В шапке конфликтуют контактные реквизиты.')
  }
  const fence = /^:+/.exec(raw(head))![0]
  const nativeHead = body.filter((node) => node !== channel && raw(node) !== '::links').map(raw).join('\n\n')
  const { sections: _, ...parsedHead } = parseDsl(`${fence}header${directiveAttributes({ theme, accent, avatar })}\n${nativeHead}\n${fence}`).document
  if (parsedHead.title !== undefined && title !== undefined) throw new Error('В шапке два описания.')
  const header = headerSchema.parse({ ...parsedHead, ...legacy, title: title ?? parsedHead.title, phone: channelPhone ?? phone, contacts })
  const parts = new Map<LegacyDocument['sections'][number], string>()
  const sections = nodes.map((node) => {
    if (node.type !== 'containerDirective') throw new Error('Ожидается директива секции.')
    let data: unknown
    if (node.name === 'contacts' || node.name === 'map') {
      const fields = block(source, node, node.name === 'map' ? ['address'] : [])
      if (fields.nodes.length) throw new Error('В старом блоке карты или контактов ожидается пустое тело.')
      data = { type: node.name, title: fields.title, ...fields.attributes }
    } else data = sectionFields(source, node)
    const section = sectionSchema.parse(data)
    parts.set(section, raw(node))
    return section
  })
  const document = migrateDocument({ ...header, sections })
  return checkConverted([serializeHeader(document), ...document.sections.map((section) => parts.get(section) ?? serializeSection(section))].join('\n\n') + '\n', document)
}

function checkConverted(source: string, document: DocumentJson): string {
  const parsed = parseDsl(source).document
  if (!isDeepStrictEqual(parsed, document) || validateDocument(parsed).some(({ severity }) => severity === 'error')) {
    throw new Error('Преобразование изменило данные сайта или создало ошибку.')
  }
  return source
}

function convertLegacyDocument(legacy: LegacyDocument): string {
  const migrated = migrateDocument(legacy)
  return checkConverted(serializeDsl(migrated), migrated)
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
        const parsed = parseDsl(dsl).document
        if (!validateDocument(parsed).some(({ severity }) => severity === 'error')) return dsl
      } catch {
        // Прежний Markdown конвертируется перед обработкой архивного YAML.
      }
      const converted = migrateMarkdown(convertPreviousMarkdown(dsl) ?? dsl)
      if (converted !== undefined) return converted
    }
    const legacy = dsl.replace(/^\uFEFF?---[ \t]*\r?\n([\s\S]*?)\r?\n---[ \t]*(?=\r?\n|$)/, (_, body: string) => {
      let size = 3
      for (const [, run] of body.matchAll(/^ {0,3}(:{3,})/gm)) size = Math.max(size, run.length + 1)
      const fence = ':'.repeat(size)
      return `${fence}header\n${body}\n${fence}`
    })
    return convertLegacyDocument(parseYamlDsl(legacy).document)
  }
  if (document !== null && document !== undefined) {
    return convertLegacyDocument(storedDocumentSchema.parse(document))
  }
  return markdown === null ? null : convertLegacyDocument(parseMarkdown(markdown))
}
