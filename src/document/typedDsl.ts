// Второй, экспериментальный формат хранения: обычный Markdown с типизированными
// заголовками H2. Модуль не подключён к рабочему парсеру dsl.ts. Он нужен, чтобы
// проверить round-trip и объём кода до решения о замене директив.
import { unified } from 'unified'
import remarkParse from 'remark-parse'
import remarkGfm from 'remark-gfm'
import remarkStringify from 'remark-stringify'
import type { Code, Heading, Link, List, ListItem, Paragraph, PhrasingContent, RootContent, Table } from 'mdast'
import { AMENITIES, type AmenityKey } from './schema/amenities.ts'
import { sectionSchema, storedDocumentSchema, type DocumentJson, type SectionJson } from './schema/document.ts'
import { CONTACT_NAMES } from './schema/header.ts'
import { iconSchema } from './schema/icons.ts'

export const typedMarkdown = unified().use(remarkParse).use(remarkGfm)
const writer = unified().use(remarkGfm, { tablePipeAlign: false }).use(remarkStringify, { bullet: '-' })

type Node = RootContent
type Header = Omit<DocumentJson, 'sections'>
type Section = Record<string, unknown>

const sectionTypes = new Set<string>(sectionSchema.options.map(({ shape }) => shape.type.value))
const headerFields = new Set(['theme', 'accent', 'business', 'currency', 'avatar', 'location', 'phone', 'city', 'address'])
const contactFields = new Set<string>(CONTACT_NAMES)

/** Новый формат начинается с H1, старый — с директивы :::header. */
export function isTypedDsl(source: string): boolean {
  const first = typedMarkdown.parse(source).children[0]
  return first?.type === 'heading' && first.depth === 1
}

function sourceOf(source: string, node: Node): string {
  return source.slice(node.position?.start.offset, node.position?.end.offset)
}

function inlineText(children: readonly PhrasingContent[]): string {
  return children.map((child) => {
    if (child.type === 'text' || child.type === 'inlineCode') return child.value
    if (child.type === 'break') return '\n'
    if ('children' in child) return inlineText(child.children)
    return ''
  }).join('')
}

function headingText(node: Heading): string {
  return inlineText(node.children)
}

function sectionHead(node: Node): { type: string; title: string } | undefined {
  if (node.type !== 'heading' || node.depth !== 2) return undefined
  const match = /^([a-z]+)\s*:\s*([\s\S]*)$/i.exec(headingText(node))
  if (!match) return undefined
  const type = match[1].toLowerCase()
  return sectionTypes.has(type) ? { type, title: match[2].trim() } : undefined
}

function blockSource(source: string, nodes: readonly Node[]): string {
  if (!nodes.length) return ''
  const start = nodes[0].position?.start.offset
  const end = nodes.at(-1)?.position?.end.offset
  if (start === undefined || end === undefined) return ''
  return source.slice(start, end).replace(/\s+$/, '')
}

function tableRows(source: string, node: Table): string[][] {
  return node.children.map((row) => row.children.map(({ children }) =>
    children.length
      ? source.slice(children[0].position?.start.offset, children.at(-1)?.position?.end.offset).replace(/\\\|/g, '|')
      : ''))
}

const propertyLine = /^([^:\n]+?)\s*:\s*([\s\S]*)$/

function propertyOf(source: string, item: ListItem): { key: string; value: string } | undefined {
  if (item.checked != null || item.children.length !== 1) return undefined
  const [paragraph] = item.children
  if (paragraph.type !== 'paragraph' || paragraph.children.length === 1 && paragraph.children[0].type === 'link') return undefined
  const raw = sourceOf(source, paragraph).trim()
  const match = propertyLine.exec(raw)
  return match ? { key: match[1].trim(), value: match[2].trim() } : undefined
}

function linkOf(item: ListItem): { label: string; url: string; title?: string } | undefined {
  if (item.checked != null || item.children.length !== 1) return undefined
  const [paragraph] = item.children
  if (paragraph.type !== 'paragraph' || paragraph.children.length !== 1) return undefined
  const [link] = paragraph.children
  if (link.type !== 'link' || !link.url) return undefined
  return { label: inlineText(link.children), url: link.url, ...(link.title ? { title: link.title } : {}) }
}

type HeaderLink = NonNullable<Header['links']>[number]

function headerLink(item: ListItem): HeaderLink | undefined {
  const link = linkOf(item)
  if (!link) return undefined
  const icon = link.title && iconSchema.safeParse(link.title).success ? link.title as HeaderLink['icon'] : undefined
  return { label: link.label, url: link.url, ...(icon ? { icon } : {}) }
}

function assignHeader(header: Record<string, unknown>, key: string, value: string) {
  if (key === 'primary') return assignContact(header, 'primary', value)
  if (key.startsWith('contacts.')) {
    const name = key.slice('contacts.'.length)
    if (!contactFields.has(name) && name !== 'primary') throw new Error(`Неизвестное поле шапки ${key}.`)
    return assignContact(header, name, value)
  }
  if (!headerFields.has(key)) throw new Error(`Неизвестное поле шапки ${key}.`)
  if (header[key] !== undefined && header[key] !== value) throw new Error(`Поле шапки ${key} задано дважды.`)
  header[key] = value
}

function assignContact(header: Record<string, unknown>, key: string, value: string) {
  const contacts = (header.contacts ?? {}) as Record<string, string>
  if (contacts[key] !== undefined && contacts[key] !== value) throw new Error(`Контакт ${key} задан дважды.`)
  contacts[key] = value
  header.contacts = contacts
}

function readHeader(source: string, nodes: readonly Node[]): Record<string, unknown> {
  const [name, ...rest] = nodes
  if (!name || name.type !== 'heading' || name.depth !== 1) throw new Error('Начните сайт с заголовка #.')
  const header: Record<string, unknown> = { name: headingText(name) }
  const first = rest[0]
  const afterTitle = first?.type === 'paragraph' ? rest.slice(1) : rest
  if (first?.type === 'paragraph') header.title = inlineText(first.children)
  const list = afterTitle[0]
  if (list) {
    if (list.type !== 'list' || list.ordered) {
      throw new Error('После названия ожидаются необязательные абзац описания и список полей шапки.')
    }
    const links: ReturnType<typeof headerLink>[] = []
    for (const item of list.children) {
      const link = headerLink(item)
      if (link) {
        links.push(link)
        continue
      }
      const property = propertyOf(source, item)
      if (!property) throw new Error('Запишите поле шапки как «ключ: значение» или ссылку Markdown.')
      assignHeader(header, property.key, property.value)
    }
    if (links.length) header.links = links
  }
  if (afterTitle[list ? 1 : 0]) throw new Error('В шапке допустимы один абзац описания и один список полей.')
  return header
}

function leadingProps(source: string, heading: Heading, nodes: readonly Node[], allowed: Set<string>): {
  props: Record<string, string>
  rest: Node[]
} | undefined {
  const [list] = nodes
  if (!list || list.type !== 'list' || list.ordered) return undefined
  if (list.position?.start.line !== (heading.position?.end.line ?? 0) + 1) return undefined
  const props: Record<string, string> = {}
  for (const item of list.children) {
    const property = propertyOf(source, item)
    if (!property || !allowed.has(property.key)) return undefined
    if (props[property.key] !== undefined) throw new Error(`Поле ${property.key} задано дважды.`)
    props[property.key] = property.value
  }
  return { props, rest: [...nodes.slice(1)] }
}

function itemsOf(nodes: readonly Node[]): { heading: Heading; body: Node[] }[] {
  const items: { heading: Heading; body: Node[] }[] = []
  let current: { heading: Heading; body: Node[] } | undefined
  for (const node of nodes) {
    if (node.type === 'heading' && node.depth === 3) {
      current = { heading: node, body: [] }
      items.push(current)
    } else if (current) current.body.push(node)
    else throw new Error('Секция с элементами должна начинаться с заголовка ###.')
  }
  return items
}

function singleList(nodes: readonly Node[], message: string): List | undefined {
  const [list, extra] = nodes
  if (!list) return undefined
  if (list.type !== 'list' || list.ordered || extra) throw new Error(message)
  return list
}

function listText(item: ListItem, message: string): string {
  if (item.checked != null || item.children.length !== 1) throw new Error(message)
  const [paragraph] = item.children
  if (paragraph.type !== 'paragraph') throw new Error(message)
  const text = inlineText(paragraph.children)
  if (text.includes('\n') || text.includes('\r')) throw new Error(message)
  return text
}

const serviceColumns = { Название: 'title', Цена: 'price', Длительность: 'duration', Описание: 'description' } as const

function serviceTable(source: string, table: Table): Section {
  const [headers, ...rows] = tableRows(source, table)
  if (!headers) throw new Error('Проверьте таблицу услуг.')
  const keys = headers.map((header) => Object.hasOwn(serviceColumns, header) ? serviceColumns[header as keyof typeof serviceColumns] : undefined)
  if (keys.includes(undefined) || !keys.includes('title') || new Set(keys).size !== keys.length ||
    rows.some((row) => row.length !== keys.length || !row[keys.indexOf('title')])) {
    throw new Error('Проверьте столбцы и ширину таблицы услуг. Название обязательно.')
  }
  return { items: rows.map((row) => Object.fromEntries(row.flatMap((value, index) => value ? [[keys[index], value]] : []))) }
}

const amenityLabels = new Map<string, AmenityKey>()
for (const key of Object.keys(AMENITIES) as AmenityKey[]) {
  const amenity = AMENITIES[key] as { label: string; promptLabel?: string }
  for (const label of [key, amenity.label, amenity.promptLabel]) {
    if (label) amenityLabels.set(label.toLowerCase().replace(/\s+/g, ' '), key)
  }
}

const contactListFields: Record<string, string> = {
  телефон: 'phone', phone: 'phone',
  город: 'city', city: 'city',
  адрес: 'address', address: 'address',
  основной: 'contacts.primary', primary: 'contacts.primary',
}

const contactLinkFields: Record<string, string> = {
  telegram: 'contacts.telegram', whatsapp: 'contacts.whatsapp',
  вконтакте: 'contacts.vk', vk: 'contacts.vk', max: 'contacts.max', instagram: 'contacts.instagram',
  почта: 'contacts.email', email: 'contacts.email', сайт: 'contacts.website', website: 'contacts.website',
}

function contactField(label: string, url: string): string {
  const named = contactLinkFields[label.trim().toLowerCase()]
  if (named) return named
  if (/^mailto:/i.test(url)) return 'contacts.email'
  if (/^https?:\/\/(?:www\.)?(?:t\.me|telegram\.me)\//i.test(url)) return 'contacts.telegram'
  if (/^https?:\/\/(?:www\.)?wa\.me\//i.test(url)) return 'contacts.whatsapp'
  if (/^https?:\/\/(?:www\.|m\.)?vk\.(?:com|ru)\//i.test(url)) return 'contacts.vk'
  if (/^https?:\/\/(?:www\.)?max\.ru\//i.test(url)) return 'contacts.max'
  if (/^https?:\/\/(?:www\.)?instagram\.com\//i.test(url)) return 'contacts.instagram'
  return 'contacts.website'
}

function contactValue(field: string, value: string): string {
  return field === 'contacts.email' ? value.replace(/^mailto:/i, '') : value
}

function contactsPatch(source: string, list: List): Record<string, string> {
  const patch: Record<string, string> = {}
  const put = (field: string, value: string) => {
    if (patch[field] !== undefined && patch[field] !== value) throw new Error(`Контакт ${field} задан дважды.`)
    patch[field] = value
  }
  for (const item of list.children) {
    const link = linkOf(item)
    if (link) {
      const field = contactField(link.label, link.url)
      put(field, contactValue(field, link.url))
      continue
    }
    const property = propertyOf(source, item)
    if (!property) throw new Error('Запишите контакт как «Название: значение» или ссылку Markdown.')
    const field = contactListFields[property.key.toLowerCase()]
    if (!field) throw new Error(`Неизвестный контакт ${property.key}.`)
    put(field, property.value)
  }
  return patch
}

interface ParsedSection {
  sections: Section[]
  parts: string[]
  patch?: Record<string, string>
}

function parseSection(source: string, start: number, end: number, head: { type: string; title: string }, body: readonly Node[]): ParsedSection {
  const part = source.slice(start, end).replace(/\s+$/, '')
  const fields: Section = { type: head.type, title: head.title }

  switch (head.type) {
    case 'text':
      return { sections: [{ ...fields, content: blockSource(source, body) }], parts: [part] }
    case 'table': {
      if (!body.length) return { sections: [{ ...fields, headers: [], rows: [] }], parts: [part] }
      const [table, ...extra] = body
      if (table.type !== 'table') throw new Error('Тело таблицы должно содержать одну GFM-таблицу.')
      const [headers, ...rows] = tableRows(source, table)
      if (!headers) throw new Error('Проверьте таблицу.')
      const sections: Section[] = [{ ...fields, headers, rows }]
      const parts = [source.slice(start, table.position?.end.offset ?? end).replace(/\s+$/, '')]
      if (extra.length) {
        sections.push({ type: 'text', title: 'Дополнительно', content: blockSource(source, extra) })
        parts.push(source.slice(extra[0].position?.start.offset ?? start, end).replace(/\s+$/, ''))
      }
      return { sections, parts }
    }
    case 'services': {
      if (!body.length) return { sections: [{ ...fields, items: [] }], parts: [part] }
      if (body[0].type === 'table') {
        const [table, extra] = body
        if (extra) throw new Error('После таблицы услуг допустим только один блок. Перенесите текст в отдельную секцию text.')
        return { sections: [{ ...fields, ...serviceTable(source, table) }], parts: [part] }
      }
      const items = itemsOf(body).map(({ heading: itemHeading, body: itemBody }) => {
        const leading = leadingProps(source, itemHeading, itemBody, new Set(['price', 'duration', 'description']))
        const props = leading?.props ?? {}
        const description = [props.description, blockSource(source, leading?.rest ?? itemBody)].filter(Boolean).join('\n\n')
        return {
          title: headingText(itemHeading),
          ...(props.price ? { price: props.price } : {}),
          ...(props.duration ? { duration: props.duration } : {}),
          ...(description ? { description } : {}),
        }
      })
      return { sections: [{ ...fields, items }], parts: [part] }
    }
    case 'cards': {
      const items = itemsOf(body).map(({ heading: itemHeading, body: itemBody }) => {
        const leading = leadingProps(source, itemHeading, itemBody, new Set(['icon', 'url', 'link', 'tags']))
        const props = leading?.props ?? {}
        const url = props.url ?? props.link
        const description = blockSource(source, leading?.rest ?? itemBody)
        return {
          title: headingText(itemHeading),
          ...(description ? { description } : {}),
          ...(props.icon ? { icon: props.icon } : {}),
          ...(url ? { url } : {}),
          ...(props.tags ? { tags: props.tags } : {}),
        }
      })
      return { sections: [{ ...fields, items }], parts: [part] }
    }
    case 'code': {
      const [code, extra] = body
      if (!code || code.type !== 'code' || extra) throw new Error('Тело секции code — одна ограда программного кода.')
      if (code.meta) throw new Error('В ограде кода укажите только язык.')
      const raw = sourceOf(source, code)
      const ticks = /^ {0,3}(`{3,}|~{3,})/.exec(raw)?.[1]
      if (!ticks || !new RegExp(`\\r?\\n {0,3}${ticks}${ticks[0]}*[ \\t]*$`).test(raw)) {
        throw new Error('Закройте ограду программного кода.')
      }
      return { sections: [{ ...fields, code: code.value, ...(code.lang ? { lang: code.lang } : {}) }], parts: [part] }
    }
    case 'accordion': {
      const items = itemsOf(body).map(({ heading: itemHeading, body: itemBody }) => ({
        title: headingText(itemHeading),
        content: blockSource(source, itemBody),
      }))
      return { sections: [{ ...fields, items }], parts: [part] }
    }
    case 'reviews': {
      const items = itemsOf(body).map(({ heading: itemHeading, body: itemBody }) => {
        const leading = leadingProps(source, itemHeading, itemBody, new Set(['author', 'rating', 'date']))
        const props = leading?.props ?? {}
        const title = headingText(itemHeading)
        const author = props.author ?? (title === 'Отзыв' ? undefined : title)
        return {
          ...(author ? { author } : {}),
          text: blockSource(source, leading?.rest ?? itemBody),
          ...(props.rating ? { rating: props.rating } : {}),
          ...(props.date ? { date: props.date } : {}),
        }
      })
      return { sections: [{ ...fields, items }], parts: [part] }
    }
    case 'hours': {
      const list = singleList(body, 'Запишите расписание одним маркированным списком.')
      const lines = list ? list.children.map((item) => listText(item, 'Каждая строка расписания — отдельный пункт списка.')) : []
      return { sections: [{ ...fields, lines }], parts: [part] }
    }
    case 'amenities': {
      const list = singleList(body, 'Запишите удобства одним маркированным списком.')
      const items = list ? list.children.map((item) => {
        const line = listText(item, 'Каждое удобство — отдельный пункт списка.')
        const [rawLabel, ...detail] = line.split(' — ')
        const label = rawLabel.trim().toLowerCase().replace(/\s+/g, ' ')
        const key = amenityLabels.get(label)
        if (!key) throw new Error(`Неизвестное удобство «${rawLabel.trim()}».`)
        return { key, ...(detail.length ? { text: detail.join(' — ').trim() } : {}) }
      }) : []
      return { sections: [{ ...fields, items }], parts: [part] }
    }
    case 'map': {
      const list = singleList(body, 'Для карты допустим только список с полем address.')
      if (!list) return { sections: [{ ...fields }], parts: [part] }
      let address: string | undefined
      for (const item of list.children) {
        const property = propertyOf(source, item)
        if (!property || property.key !== 'address') throw new Error('Для карты допустимо только поле address.')
        if (address !== undefined) throw new Error('Поле address задано дважды.')
        address = property.value
      }
      return { sections: [{ ...fields, ...(address ? { address } : {}) }], parts: [part] }
    }
    case 'contacts': {
      const list = singleList(body, 'Контакты задаются одним списком.')
      return { sections: [{ ...fields }], parts: [part], ...(list ? { patch: contactsPatch(source, list) } : {}) }
    }
  }
  throw new Error('Неизвестный тип секции.')
}

export function readTypedDsl(source: string, { recover = false } = {}) {
  const nodes = typedMarkdown.parse(source).children
  const firstSection = nodes.findIndex((node) => sectionHead(node) !== undefined)
  const errors: string[] = []
  const sections: Section[] = []
  const parts: string[] = []
  let header: Record<string, unknown> = {}
  const headerNodes = firstSection < 0 ? nodes : nodes.slice(0, firstSection)
  try {
    header = readHeader(source, headerNodes)
    parts.push(source.slice(0, firstSection < 0 ? source.length : nodes[firstSection].position?.start.offset).replace(/\s+$/, ''))
  } catch (error) {
    errors.push(`Шапка: ${(error as Error).message}`)
  }
  for (let i = firstSection < 0 ? nodes.length : firstSection; i < nodes.length;) {
    const heading = nodes[i] as Heading
    const head = sectionHead(heading)!
    let end = i + 1
    while (end < nodes.length && sectionHead(nodes[end]) === undefined) end += 1
    const startOffset = heading.position?.start.offset ?? 0
    const endOffset = end < nodes.length ? nodes[end].position?.start.offset ?? source.length : source.length
    try {
      const parsed = parseSection(source, startOffset, endOffset, head, nodes.slice(i + 1, end))
      sections.push(...parsed.sections)
      parts.push(...parsed.parts)
      if (parsed.patch) {
        try {
          for (const [key, value] of Object.entries(parsed.patch)) assignHeader(header, key, value)
        } catch (error) {
          errors.push(`Строка ${heading.position?.start.line ?? 1}: ${(error as Error).message}`)
        }
      }
    } catch (error) {
      errors.push(`Строка ${heading.position?.start.line ?? 1}: ${(error as Error).message}`)
      if (recover) {
        sections.push({
          type: 'text',
          title: head.title || 'Дополнительно',
          content: blockSource(source, nodes.slice(i + 1, end)),
        })
        parts.push(source.slice(startOffset, endOffset).replace(/\s+$/, ''))
      }
    }
    i = end
  }
  return { raw: { ...header, sections }, parts, errors }
}

function schemaError(raw: Record<string, unknown>): string | undefined {
  const result = storedDocumentSchema.safeParse(raw)
  if (result.success) return
  const issue = result.error.issues[0]
  return `${issue.path.join('.') || 'Документ'}: ${issue.message}`
}

export function parseTypedDsl(source: string) {
  const { raw, parts, errors } = readTypedDsl(source)
  if (errors.length) throw new Error(errors[0])
  const invalid = schemaError(raw)
  if (invalid) throw new Error(invalid)
  const document = storedDocumentSchema.parse(raw)
  if (!document.name.trim()) throw new Error('Укажите название сайта в заголовке #.')
  return { document, parts }
}

/** Восстановление для генерации: сломанная секция сохраняется как обычный text. */
export function recoverTypedDsl(source: string) {
  const { raw, parts, errors } = readTypedDsl(source, { recover: true })
  const invalid = schemaError(raw)
  if (invalid) errors.push(invalid)
  const document = invalid ? null : storedDocumentSchema.parse(raw)
  return { document, parts, errors }
}

function oneLine(value: string, field: string): string {
  if (/[\r\n]/.test(value)) throw new Error(`Поле ${field} должно занимать одну строку.`)
  return value
}

function renderTable(rows: string[][]): string {
  const line = (cells: string[]) => `| ${cells.map((cell) => oneLine(cell, 'таблицы').replace(/\|/g, '\\|')).join(' | ')} |`
  return [line(rows[0]), `| ${rows[0].map(() => '---').join(' | ')} |`, ...rows.slice(1).map(line)].join('\n')
}

function renderLink({ label, url, icon }: { label: string; url: string; icon?: string }): string {
  const link: Link = { type: 'link', url, title: icon ?? null, children: [{ type: 'text', value: label }] }
  const paragraph: Paragraph = { type: 'paragraph', children: [link] }
  return writer.stringify({ type: 'root', children: [paragraph] }).trimEnd()
}

function renderList(lines: string[]): string {
  return lines.map((line) => `- ${oneLine(line, 'списка')}`).join('\n')
}

function body(section: string, content: string): string {
  return content ? `${section}\n\n${content}` : section
}

function itemBlock(heading: string, props: string[], content?: string): string {
  return [heading, ...props, ...(content ? ['', content] : [])].join('\n')
}

function paragraphMarkdown(text: string): string {
  return writer.stringify({
    type: 'root',
    children: [{ type: 'paragraph', children: [{ type: 'text', value: text }] }],
  }).trimEnd()
}

function inlineMarkdown(text: string, field: string): string {
  return paragraphMarkdown(oneLine(text, field))
}

function headingLine(depth: 1 | 3, text: string): string {
  return `${'#'.repeat(depth)} ${inlineMarkdown(text, 'заголовка')}`
}

function sectionHeadline(type: string, title: string): string {
  return title ? `## ${type}: ${inlineMarkdown(title, 'заголовка')}` : `## ${type}:`
}

function propsLines(props: [string, string | undefined][]): string[] {
  return props.flatMap(([key, value]) => value ? [`- ${key}: ${oneLine(value, key)}`] : [])
}

export function serializeTypedHeader({ sections: _, ...header }: DocumentJson | (Header & { sections?: never })): string {
  const lines = [headingLine(1, header.name)]
  if (header.title !== undefined) {
    if (/\n\s*\n/.test(header.title)) throw new Error('Описание title должно быть одним абзацем.')
    lines.push('', paragraphMarkdown(header.title))
  }
  const props: [string, string | undefined][] = [
    ['theme', header.theme], ['accent', header.accent], ['business', header.business], ['currency', header.currency],
    ['avatar', header.avatar], ['location', header.location], ['phone', header.phone], ['city', header.city],
    ['address', header.address],
    ...CONTACT_NAMES.map((key) => [`contacts.${key}`, header.contacts?.[key]] as [string, string | undefined]),
    ['primary', header.contacts?.primary],
  ]
  const propertyLines = propsLines(props)
  const links = (header.links ?? []).map((link) => `- ${renderLink(link)}`)
  if (propertyLines.length || links.length) lines.push('', ...propertyLines, ...links)
  return lines.join('\n')
}

export function serializeTypedSection(section: SectionJson): string {
  const head = sectionHeadline(section.type, section.title)
  switch (section.type) {
    case 'text':
      return body(head, section.content.replace(/^\s+|\s+$/g, ''))
    case 'table':
      if (!section.headers.length) {
        if (section.rows.length) throw new Error('Таблица без заголовков не выражается в GFM.')
        return head
      }
      return body(head, renderTable([section.headers, ...section.rows]))
    case 'services':
      return serializeServices(head, section)
    case 'cards':
      return body(head, section.items.map((item) => itemBlock(
        headingLine(3, item.title),
        propsLines([['icon', item.icon], ['url', item.url], ['tags', item.tags]]),
        item.description,
      )).join('\n\n'))
    case 'accordion':
      return body(head, section.items.map((item) => itemBlock(headingLine(3, item.title), [], item.content)).join('\n\n'))
    case 'reviews':
      return body(head, section.items.map((item) => itemBlock(
        headingLine(3, item.author ?? 'Отзыв'),
        propsLines([['author', item.author === 'Отзыв' ? item.author : undefined], ['rating', item.rating], ['date', item.date]]),
        item.text,
      )).join('\n\n'))
    case 'hours':
      return body(head, renderList(section.lines))
    case 'amenities':
      return body(head, renderList(section.items.map((item) => item.text ? `${AMENITIES[item.key].label} — ${item.text}` : AMENITIES[item.key].label)))
    case 'code':
      return body(head, writer.stringify({
        type: 'root',
        children: [{ type: 'code', lang: section.lang || null, meta: null, value: section.code } satisfies Code],
      }).trimEnd())
    case 'map':
      return body(head, section.address ? `- address: ${oneLine(section.address, 'address')}` : '')
    case 'contacts':
      return head
  }
}

function serializeServices(head: string, section: Extract<SectionJson, { type: 'services' }>): string {
  const columns = Object.entries(serviceColumns).filter(([, key]) =>
    key === 'title' || section.items.some((item) => item[key] !== undefined))
  const singleLine = section.items.every((item) => Object.values(item).every((value) => typeof value !== 'string' || !/[\r\n]/.test(value)))
  if (singleLine) {
    const rows = [columns.map(([label]) => label), ...section.items.map((item) => columns.map(([, key]) => item[key] ?? ''))]
    const candidate = body(head, renderTable(rows))
    try {
      const parsed = parseTypedDsl(`# Проверка\n\n${candidate}`)
      if (JSON.stringify(parsed.document.sections) === JSON.stringify([section])) return candidate
    } catch {
      // Полная H3-форма ниже сохраняет многострочные описания.
    }
  }
  return body(head, section.items.map((item) => itemBlock(
    headingLine(3, item.title),
    propsLines([['price', item.price], ['duration', item.duration]]),
    item.description,
  )).join('\n\n'))
}

export function serializeTypedDsl(document: DocumentJson): string {
  return [serializeTypedHeader(document), ...document.sections.map(serializeTypedSection)].join('\n\n') + '\n'
}
