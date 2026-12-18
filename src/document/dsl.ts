import { unified } from 'unified'
import remarkParse from 'remark-parse'
import remarkDirective from 'remark-directive'
import remarkGfm from 'remark-gfm'
import { CONTACT_NAMES, headerSchema } from './schema/header.ts'
import { sectionSchema, storedDocumentSchema, type DocumentJson, type SectionJson } from './schema/document.ts'

export const markdown = unified().use(remarkParse).use(remarkDirective).use(remarkGfm)
type Header = Omit<DocumentJson, 'sections'>
type Node = ReturnType<typeof markdown.parse>['children'][number]
type Directive = Extract<Node, { type: 'containerDirective' }>
type Leaf = Extract<Node, { type: 'leafDirective' }>
type List = Extract<Node, { type: 'list' }>
const headerAttributes = Object.keys(headerSchema.omit({ name: true, links: true, contacts: true, phone: true }).shape)
const channelAttributes = ['phone', ...CONTACT_NAMES, 'primary', 'empty']
const sectionTypes = new Set<string>(sectionSchema.options.map(({ shape }) => shape.type.value))
const serviceColumns = { Название: 'title', Цена: 'price', Длительность: 'duration', Описание: 'description' } as const
const itemDirectives = {
  cards: { name: 'card', body: 'description', attributes: ['url', 'icon', 'tags'] },
  reviews: { name: 'review', body: 'text', attributes: ['author', 'rating', 'date'] },
  accordion: { name: 'question', body: 'content', attributes: [] },
} as const
const itemNames = new Set<string>(Object.values(itemDirectives).map(({ name }) => name))

function sourceOf(source: string, node: { position?: Node['position'] }) {
  return node.position ? source.slice(node.position.start.offset, node.position.end.offset) : ''
}

function checkAttributes(opening: string, allowed?: readonly string[]) {
  if (!opening) return
  const token = /[ \t]*([a-zA-Z][\w-]*)=(?:"[^"]*"|'[^']*')(?=[ \t]|$)/y
  const keys = new Set<string>()
  const content = opening.slice(1, -1).trimEnd()
  if (!opening.startsWith('{') || !opening.endsWith('}')) throw new Error('Повреждены атрибуты директивы.')
  while (token.lastIndex < content.length) {
    const match = token.exec(content)
    if (!match) throw new Error('Запишите атрибут в виде имя="значение".')
    const key = match[1]
    if (keys.has(key)) throw new Error(`Повторный атрибут ${key}.`)
    if (allowed && !allowed.includes(key)) throw new Error(`Неизвестный атрибут ${key}.`)
    keys.add(key)
  }
}

export function block(source: string, node: Directive, allowed?: readonly string[]) {
  const raw = sourceOf(source, node)
  const fence = /^:+/.exec(raw)?.[0]
  const end = fence && new RegExp(`\\r?\\n {0,3}${fence}:*[ \\t]*$`).exec(raw)
  if (!fence || !end) throw new Error('Проверьте открывающую и закрывающую строки блока.')
  if (node.children.some((child) => child.type === 'containerDirective' && sourceOf(source, child).startsWith(fence))) {
    throw new Error('Закройте предыдущую секцию перед началом следующей.')
  }

  const [first] = node.children
  const label = first?.type === 'paragraph' && first.data?.directiveLabel ? first : undefined
  const start = node.position?.start.offset ?? 0
  const newline = raw.indexOf('\n')
  checkAttributes(raw.slice(label ? label.position!.end.offset! - start : fence.length + node.name.length, newline).trimEnd(), allowed)
  return {
    body: raw.slice(newline + 1, end.index),
    title: label && plain(label.children),
    nodes: label ? node.children.slice(1) : node.children,
    attributes: node.attributes ?? {},
  }
}

type Inline = Extract<Node, { type: 'paragraph' }>['children'][number]

function literalValue(child: Inline): string | undefined {
  if (child.type === 'text') return child.value
  if (child.type === 'link' && child.children.length === 1 && child.children[0].type === 'text' && child.title == null) {
    const { value } = child.children[0]
    if (child.url === value || child.url === 'mailto:' + value || child.url === 'http://' + value) return value
  }
}

export function plain(children: readonly Inline[]) {
  return children.map((child) => {
    const value = literalValue(child)
    if (value === undefined) throw new Error('Ожидается обычный текст. Для буквальных знаков Markdown используйте экранирование.')
    return value
  }).join('')
}

// A zero-child label can be absent or explicitly empty in remark.
export function leafFields(source: string, node: Leaf | Extract<Inline, { type: 'textDirective' }>, needsLabel: boolean, allowed?: readonly string[]) {
  const prefixLength = node.name.length + (node.type === 'leafDirective' ? 2 : 1)
  const opening = sourceOf(source, node).slice(prefixLength).trimEnd()
  const labelEnd = node.children.at(-1)?.position?.end.offset
  // GFM-ссылки, построенные из HTML-сущностей, иногда не имеют исходной позиции.
  const labelLength = labelEnd === undefined ? (/^\[(?:\\.|[^\]\\])*\]/.exec(opening)?.[0].length ?? 0) :
    labelEnd - node.position!.start.offset! - prefixLength + 1
  if (needsLabel !== Boolean(labelLength)) throw new Error('Проверьте метку однострочной директивы.')
  checkAttributes(opening.slice(labelLength), allowed)
  return node.attributes ?? {}
}

function listParagraphs(list: List) {
  return list.children.map(({ children, checked }) => {
    const [paragraph, extra] = children
    if (checked != null || extra || (paragraph && paragraph.type !== 'paragraph')) {
      throw new Error('Ожидается маркированный список, один абзац на пункт.')
    }
    return paragraph?.children ?? []
  })
}

function headerFields(source: string, node: Directive, extraParagraphs?: string[]) {
  const { title, nodes, attributes } = block(source, node, extraParagraphs ? undefined : headerAttributes)
  if (Object.hasOwn(attributes, 'phone')) throw new Error('Укажите телефон в ::channels.')
  if (title !== undefined) throw new Error('Название сайта задаётся внутри header.')
  const [heading] = nodes
  const named = heading?.type === 'heading' && heading.depth === 1
  const result: Record<string, unknown> = { ...attributes, ...(named ? { name: plain(heading.children) } : {}) }
  let channels = false
  for (let index = named ? 1 : 0; index < nodes.length; index++) {
    const child = nodes[index]
    if (child.type === 'paragraph' && !Object.hasOwn(result, 'title') && !result.links && !channels) {
      result.title = plain(child.children)
    } else if (child.type === 'list' && !child.ordered && !result.links) {
      result.links = listParagraphs(child).map(([link, extra]) => {
        if (link?.type !== 'link' || extra) throw new Error('В каждом пункте шапки укажите одну ссылку.')
        return { label: plain(link.children), url: link.url, ...(link.title == null ? {} : { icon: link.title }) }
      })
    } else if (child.type === 'leafDirective' && child.name === 'channels' && !channels) {
      channels = true
      const { phone, empty, ...contacts } = leafFields(source, child, false,
        extraParagraphs ? undefined : channelAttributes)
      if (empty !== undefined && (empty !== 'true' || phone === undefined || Object.keys(contacts).length)) {
        throw new Error('Атрибут empty допустим только для пустого набора каналов с телефоном.')
      }
      if (phone !== undefined) result.phone = phone
      if (phone === undefined || empty || Object.keys(contacts).length) result.contacts = contacts
    } else if (child.type === 'leafDirective' && sourceOf(source, child) === '::links' && !result.links) {
      result.links = []
    } else if (extraParagraphs && named && child.type === 'paragraph' && !result.links && !channels) {
      extraParagraphs.push(sourceOf(source, child))
    } else {
      throw new Error('После названия ожидаются описание, список ссылок и ::channels.')
    }
  }
  return result
}

function tableRows(source: string, node: Extract<Node, { type: 'table' }>, services: boolean) {
  return node.children.map((row) => {
    const cells = row.children.map((cell) => {
      const raw = sourceOf(source, cell).trim().replace(/^\|/, '').replace(/(?<!\\)\|$/, '').trim()
      if (services && raw === '""') return ''
      if (!cell.children.length) return services ? undefined : ''
      const values = cell.children.map(literalValue)
      return values.includes(undefined) ? raw.replace(/\\\|/g, '|') : values.join('')
    })
    return !services && cells.length === 1 && cells[0] === ':empty[]' &&
      row.children[0].children[0]?.type === 'textDirective' ? [] : cells
  })
}

function itemFields(source: string, node: Leaf, raw: string | undefined, item: typeof itemDirectives[keyof typeof itemDirectives], recovering: boolean) {
  const { name, body, attributes } = item
  const fields: Record<string, unknown> = leafFields(source, node, name !== 'review', recovering ? undefined : attributes)
  if (name !== 'review') {
    if (sourceOf(source, node).startsWith(`::${name}[[`) && node.children[0]?.type === 'link') {
      throw new Error('В метке элемента укажите название обычным текстом.')
    }
    fields.title = plain(node.children)
  }
  if (raw === undefined && name !== 'card') throw new Error(`После ::${name} укажите текст цитатой Markdown.`)
  if (raw !== undefined) {
    if (raw.split(/\r\n|[\r\n]/).some((line) => !line.startsWith('>'))) {
      throw new Error('Начните каждую строку цитаты со знака >.')
    }
    fields[body] = raw.replace(/(^|\r\n|[\r\n])> ?/g, '$1')
  }
  return fields
}

export function sectionFields(source: string, node: Directive, recover?: (message: string, item?: Node) => void) {
  const type = node.name
  if (!sectionTypes.has(type)) throw new Error(`Неизвестный тип секции ${type}.`)
  const { body, title, nodes, attributes } = block(source, node, type === 'map' ? ['address'] : type === 'code' ? ['lang'] : [])
  if (title === undefined) throw new Error('Укажите заголовок секции в квадратных скобках.')
  const fields = { title, type }
  const emptyBody = nodes.length === 0
  const onlyChild = nodes.length === 1 ? nodes[0] : undefined

  if (type === 'text') return { ...fields, content: body }
  if ((type === 'map' || type === 'contacts') && emptyBody) return { ...attributes, ...fields }
  if (type === 'code' && onlyChild?.type === 'code') {
    const raw = sourceOf(source, onlyChild)
    const ticks = /^ {0,3}(`{3,}|~{3,})/.exec(raw)?.[1]
    if (onlyChild.meta || (onlyChild.lang && Object.hasOwn(attributes, 'lang'))) throw new Error('Укажите язык кода один раз.')
    if (!ticks || !new RegExp(`\\n {0,3}${ticks}${ticks[0]}*[ \\t]*$`).test(raw)) throw new Error('Закройте ограду кода.')
    return { ...fields, code: onlyChild.value, ...(onlyChild.lang ? { lang: onlyChild.lang } : attributes) }
  }
  if ((type === 'table' || type === 'services') && (emptyBody || onlyChild?.type === 'table')) {
    const [headers = [], ...rows] = onlyChild?.type === 'table' ? tableRows(source, onlyChild, type === 'services') : []
    if (type === 'table') return { ...fields, headers, rows }
    if (!onlyChild) return { ...fields, items: [] }
    const keys = headers.map((header) => Object.hasOwn(serviceColumns, header ?? '') ? serviceColumns[header as keyof typeof serviceColumns] : undefined)
    if (keys.includes(undefined) || !keys.includes('title') || new Set(keys).size !== keys.length) {
      throw new Error('Проверьте столбцы таблицы услуг. Название обязательно.')
    }
    const items: Record<string, string>[] = []
    for (const [index, row] of rows.entries()) {
      if (row.length !== keys.length) {
        const message = `Проверьте ширину строки услуг №${index + 1}.`
        if (!recover) throw new Error(message)
        recover(message)
        continue
      }
      const service: Record<string, string> = {}
      for (const [column, value] of row.entries()) {
        const key = keys[column]
        if (key !== undefined && value !== undefined) service[key] = value
      }
      items.push(service)
    }
    return { ...fields, items }
  }
  if ((type === 'hours' || type === 'amenities') && (emptyBody || (onlyChild?.type === 'list' && !onlyChild.ordered))) {
    const lines = onlyChild?.type === 'list' ? listParagraphs(onlyChild) : []
    if (type === 'hours') return { ...fields, lines: lines.map(plain) }
    const items = lines.map(([item, extra]) => {
      if (item?.type !== 'textDirective' || item.name !== 'amenity' || extra) {
        throw new Error('Укажите каждый пункт удобств как :amenity[идентификатор].')
      }
      return { ...leafFields(source, item, true, ['text']), key: plain(item.children) }
    })
    return { ...fields, items }
  }
  const item = itemDirectives[type as keyof typeof itemDirectives]
  if (item) {
    const items: unknown[] = []
    for (let index = 0; index < nodes.length; index++) {
      const metadata = nodes[index]
      try {
        if (metadata.type !== 'leafDirective' || metadata.name !== item.name) {
          throw new Error(`Ожидается однострочная директива ::${item.name}.`)
        }
        const quote = nodes[index + 1]
        if (quote?.type === 'blockquote') index++
        items.push(itemFields(source, metadata, quote?.type === 'blockquote' ? sourceOf(source, quote) : undefined, item, Boolean(recover)))
      } catch (error) {
        if (!recover) throw error
        recover((error as Error).message, metadata)
      }
    }
    return { ...fields, items }
  }
  throw new Error(`Проверьте тело секции ${type}.`)
}

export function recoverSectionText(source: string, node = markdown.parse(source).children[0]): SectionJson | undefined {
  if (node?.type !== 'containerDirective' || !sectionTypes.has(node.name) || node.name === 'text') return
  try {
    const { body, title } = block(source, node)
    if (body.trim()) return { type: 'text', title: title ?? '', content: body }
  } catch {
    // Без проверенной ограды тело может захватить соседние секции.
  }
}

export function readDsl(source: string, recovering = false) {
  const nodes = markdown.parse(source).children
  const first = nodes[0]
  const errors: string[] = []
  const sections: unknown[] = []
  const parts: string[] = []
  const losses: { message: string; field?: string }[] = []
  function lostItem(node: Node) {
    if (node.type !== 'leafDirective' || !itemNames.has(node.name)) return
    const author = node.attributes?.author
    const label = author ? ` «${author}»` : ''
    losses.push({ message: `Не восстановлен ${node.name === 'review' ? 'отзыв' : 'элемент ::' + node.name}${label} (строка ${node.position?.start.line ?? 1}).` })
  }
  let header: Record<string, unknown> = {}
  const hasHeader = first?.type === 'containerDirective' && first.name === 'header'
  if (hasHeader) {
    parts.push(sourceOf(source, first))
    try {
      const extraParagraphs = recovering ? [] : undefined
      header = headerFields(source, first, extraParagraphs)
      if (extraParagraphs?.length) {
        const section = { type: 'text', title: 'Описание', content: extraParagraphs.join('\n\n') } as const
        sections.push(section)
        parts.push(serializeSection(section))
        errors.push('Шапка: Дополнительные абзацы перенесены в секцию «Описание».')
      }
    } catch (error) {
      errors.push(`Шапка: ${(error as Error).message}`)
    }
  } else errors.push('Начните сайт с директивы :::header.')
  let sectionIndex = -1
  for (let index = hasHeader ? 1 : 0; index < nodes.length; index++) {
    const node = nodes[index]
    const sectionNode = node.type === 'containerDirective' && node.name !== 'header'
    if (sectionNode) sectionIndex++
    const line = `Строка ${node.position?.start.line ?? 1}: `
    let section: unknown
    try {
      if (!sectionNode) throw new Error('Ожидается директива секции.')
      const parsed = sectionFields(source, node, recovering ? (message, item) => {
        errors.push(line + message)
        if (item) lostItem(item)
      } : undefined)
      // remark может включить лишние строки ::: в ленивое продолжение цитаты.
      // Присоединяем только соседнюю пару ::review + цитата с явной конечной оградой.
      if (recovering && node.name === 'reviews' && 'items' in parsed && Array.isArray(parsed.items)) {
        const [metadata, quote, closer] = nodes.slice(index + 1, index + 4)
        if (metadata?.type === 'leafDirective' && metadata.name === 'review' && quote?.type === 'blockquote') {
          const raw = sourceOf(source, quote)
          const text = raw.replace(/(?:\r?\n:::[ \t]*)+$/, '')
          const separate = closer?.type === 'paragraph' && /^:::[ \t]*(?:\r?\n:::[ \t]*)*$/.test(sourceOf(source, closer))
          if (text !== raw || separate) {
            try {
              parsed.items.push(itemFields(source, metadata, text, itemDirectives.reviews, true))
              errors.push(`Строка ${metadata.position?.start.line ?? 1}: отзыв восстановлен после преждевременной ограды.`)
              index += separate ? 3 : 2
            } catch {
              // Следующий шаг обхода сообщит о потерянном отзыве.
            }
          }
        }
      }
      section = parsed
    } catch (error) {
      errors.push(line + (error as Error).message)
      if (!recovering) continue
      section = recoverSectionText(source, node)
      if (!section) {
        lostItem(node)
        if (sectionNode) {
          const title = /^:{3,}[\w-]*\s*\[([^\]]*)\]/.exec(sourceOf(source, node))?.[1]
          losses.push({
            field: `sections[${sectionIndex}]`,
            message: `Не восстановлена секция${title ? ` «${title}»` : ''} (${node.name}).`,
          })
        }
      }
    }
    if (section) {
      sections.push(section)
      parts.push(sourceOf(source, node))
    }
  }
  return { raw: { ...header, sections }, parts, errors, losses }
}

export function parseDsl(source: string) {
  const { raw, parts, errors } = readDsl(source)
  if (errors.length) throw new Error(errors[0])
  const result = storedDocumentSchema.safeParse(raw)
  if (!result.success) {
    const issue = result.error.issues[0]
    throw new Error(`${issue.path.join('.') || 'Документ'}: ${issue.message}`)
  }
  if (!result.data.name.trim()) throw new Error('Укажите название сайта в заголовке первого уровня.')
  return { document: result.data, parts }
}

// Markdown entities preserve literal punctuation, significant spaces and line endings in inline fields.
const entity = (char: string) => `&#${char.charCodeAt(0)};`
const inline = (value: string) => value.replace(/[&<>"\\[\]`*_~|@#\r\n\t]/g, entity)
  .replace(/(^ +| +$)/g, (spaces) => spaces.replace(/ /g, entity))
  .replace(/:(?=[a-zA-Z:/])/g, entity)
  .replace(/^([+=-]|\d+[.)])/, (start) => start.replace(/[+=.)-]/g, entity))

export function directiveAttributes(fields: Record<string, string | undefined>) {
  const entries = Object.entries(fields).flatMap(([key, value]) => value === undefined ? [] : [
    `${key}="${value.replace(/[&"\\\r\n\t]/g, entity)}"`,
  ])
  return entries.length ? `{${entries.join(' ')}}` : ''
}

function enclose(type: string, body: string) {
  let size = 3
  for (const [, run] of body.matchAll(/(?:^|[\r\n])[ \t]*(:{3,})/g)) size = Math.max(size, run.length + 1)
  const fence = ':'.repeat(size)
  return `${fence}${type}\n${body ? body + (body.endsWith('\r') ? '\r\n' : '\n') : ''}${fence}`
}

export function serializeHeader({ sections: _, name, title, links, phone, contacts, ...fields }: DocumentJson | (Header & { sections?: never })) {
  const body = [`# ${inline(name)}`]
  if (title) body.push(inline(title))
  if (links) body.push(links.length ? links.map(({ label, url, icon }) =>
    `- ${markdownLink(label, url, icon)}`).join('\n') : '::links')
  if (phone !== undefined || contacts) {
    const empty = phone !== undefined && contacts && !Object.values(contacts).some((value) => value !== undefined)
    body.push(`::channels${directiveAttributes({ phone, ...contacts, empty: empty ? 'true' : undefined })}`)
  }
  return enclose(`header${directiveAttributes({ ...fields, title: title === '' ? title : undefined })}`, body.join('\n\n'))
}

function markdownLink(label: string, url: string, icon?: string) {
  return `[${inline(label)}](<${url.replace(/[&<>\\\r\n\t]/g, entity)}>${icon === undefined ? '' : ` "${icon}"`})`
}

function quote(text: string | undefined) {
  return text === undefined ? '' : '\n> ' + text.replace(/\r\n|[\r\n]/g, '$&> ')
}

function markdownTable([headers, ...rows]: string[][]) {
  const row = (cells: string[]) => `| ${cells.length ? cells.join(' | ') : ':empty[]'} |`
  return [row(headers), row(Array.from({ length: headers.length || 1 }, () => '---')), ...rows.map(row)].join('\n')
}

export function serializeSection(section: SectionJson): string {
  const opening = `${section.type}[${inline(section.title)}]`
  switch (section.type) {
    case 'text': return enclose(opening, section.content)
    case 'contacts': return enclose(opening, '')
    case 'map': return enclose(opening + directiveAttributes({ address: section.address }), '')
    case 'code': {
      const lang = section.lang
      const ordinary = lang === undefined || /^[\w+#.-]+$/.test(lang)
      let size = 3
      for (const [run] of section.code.matchAll(/`+/g)) size = Math.max(size, run.length + 1)
      const ticks = '`'.repeat(size)
      const separator = section.code.endsWith('\r') ? '\r\n' : '\n'
      return enclose(opening + directiveAttributes({ lang: ordinary ? undefined : lang }),
        `${ticks}${ordinary ? lang ?? '' : ''}\n${section.code}${separator}${ticks}`)
    }
    case 'table':
      return enclose(opening, section.headers.length || section.rows.length ?
        markdownTable([section.headers.map(inline), ...section.rows.map((row) => row.map(inline))]) : '')
    case 'services': {
      const columns = Object.entries(serviceColumns).filter(([, key]) =>
        key === 'title' || section.items.some((item) => item[key] !== undefined))
      return enclose(opening, section.items.length ? markdownTable([columns.map(([label]) => label), ...section.items.map((item) =>
        columns.map(([, key]) => item[key] === undefined ? '' : item[key] === '' ? '""' : inline(item[key]!)))]) : '')
    }
    case 'hours': return enclose(opening, section.lines.map((line) => line ? `- ${inline(line)}` : '-').join('\n'))
    case 'amenities': return enclose(opening, section.items.map(({ key, text }) =>
      `- :amenity[${inline(key)}]${directiveAttributes({ text })}`).join('\n'))
    case 'cards': return enclose(opening, section.items.map(({ title, description, ...fields }) =>
      `::card[${inline(title)}]${directiveAttributes(fields)}${quote(description)}`).join('\n\n'))
    case 'reviews': return enclose(opening, section.items.map(({ text, ...fields }) =>
      `::review${directiveAttributes(fields)}${quote(text)}`).join('\n\n'))
    case 'accordion': return enclose(opening, section.items.map(({ title, content }) =>
      `::question[${inline(title)}]${quote(content)}`).join('\n\n'))
  }
}

export function serializeDsl(document: DocumentJson) {
  return [serializeHeader(document), ...document.sections.map(serializeSection)].join('\n\n') + '\n'
}
