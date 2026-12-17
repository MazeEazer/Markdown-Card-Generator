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
type List = Extract<Node, { type: 'list' }>
const headerAttributes = Object.keys(headerSchema.omit({ name: true, links: true, contacts: true }).shape)
const sectionTypes = new Set<string>(sectionSchema.options.map(({ shape }) => shape.type.value))
const serviceColumns = { Название: 'title', Цена: 'price', Длительность: 'duration', Описание: 'description' } as const
const itemDirectives = {
  cards: { name: 'card', body: 'description', attributes: ['url', 'icon', 'tags', 'description'] },
  accordion: { name: 'question', body: 'content', attributes: [] },
} as const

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

  const [first, ...rest] = node.children
  const label = first?.type === 'paragraph' && first.data?.directiveLabel ? first : undefined
  const start = node.position?.start.offset ?? 0
  const newline = raw.indexOf('\n')
  checkAttributes(raw.slice(label ? label.position!.end.offset! - start : fence.length + node.name.length, newline).trimEnd(), allowed)
  return {
    body: raw.slice(newline + 1, end.index),
    title: label && plain(label.children),
    nodes: label ? rest : node.children,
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

function plain(children: readonly Inline[]) {
  return children.map((child) => {
    const value = literalValue(child)
    if (value === undefined) throw new Error('Ожидается обычный текст. Для буквальных знаков Markdown используйте экранирование.')
    return value
  }).join('')
}

function listParagraphs(list: List) {
  return list.children.map(({ children, checked }) => {
    if (checked != null || children.length > 1 || (children.length && children[0].type !== 'paragraph')) {
      throw new Error('Ожидается маркированный список, один абзац на пункт.')
    }
    return children[0]?.type === 'paragraph' ? children[0].children : []
  })
}

function headerFields(source: string, node: Directive, recovering: boolean) {
  const { title, nodes, attributes } = block(source, node, recovering ? undefined : headerAttributes)
  if (title !== undefined) throw new Error('Название сайта задаётся внутри header.')
  const [heading] = nodes
  const named = heading?.type === 'heading' && heading.depth === 1
  const result: Record<string, unknown> = { ...attributes, ...(named ? { name: plain(heading.children) } : {}) }
  for (const child of named ? nodes.slice(1) : nodes) {
    if (child.type === 'paragraph' && !Object.hasOwn(result, 'title') && !result.links && !result.contacts) {
      result.title = plain(child.children)
    } else if (child.type === 'list' && !child.ordered && !result.links) {
      result.links = listParagraphs(child).map(([link, extra]) => {
        if (link?.type !== 'link' || extra) throw new Error('В каждом пункте шапки укажите одну ссылку.')
        return { label: plain(link.children), url: link.url, ...(link.title == null ? {} : { icon: link.title }) }
      })
    } else if (child.type === 'leafDirective' && !child.children.length && child.name === 'contacts' && !result.contacts) {
      checkAttributes(sourceOf(source, child).slice('::contacts'.length), recovering ? undefined : [...CONTACT_NAMES, 'primary'])
      result.contacts = child.attributes ?? {}
    } else if (child.type === 'leafDirective' && sourceOf(source, child) === '::links' && !result.links) {
      result.links = []
    } else {
      throw new Error('После названия ожидаются описание, список ссылок и ::contacts.')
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
      return cell.children.every((child) => literalValue(child) !== undefined) ?
        plain(cell.children) : raw.replace(/\\\|/g, '|')
    })
    return !services && cells.length === 1 && cells[0] === ':empty[]' &&
      row.children[0].children[0]?.type === 'textDirective' ? [] : cells
  })
}

function readReview(source: string, metadata: Node, raw: string, recovering: boolean) {
  if (metadata.type !== 'leafDirective' || metadata.name !== 'review' || metadata.children.length) {
    throw new Error('Ожидается однострочная директива ::review.')
  }
  if (!raw) throw new Error('После ::review укажите текст цитатой Markdown.')
  if (raw.split(/\r\n|[\r\n]/).some((line) => !line.startsWith('>'))) {
    throw new Error('Начните каждую строку текста отзыва со знака >.')
  }
  checkAttributes(sourceOf(source, metadata).slice('::review'.length), recovering ? undefined : ['author', 'rating', 'date'])
  return { ...metadata.attributes, text: raw.replace(/(^|\r\n|[\r\n])> ?/g, '$1') }
}

function sectionFields(source: string, node: Directive, recover?: (message: string, item?: Node) => void) {
  const type = node.name
  if (!sectionTypes.has(type)) throw new Error(`Неизвестный тип секции ${type}.`)
  const allowed = type === 'map' ? ['address'] : type === 'code' ? ['lang'] : []
  const { body, title, nodes, attributes } = block(source, node, allowed)
  if (title === undefined) throw new Error('Укажите заголовок секции в квадратных скобках.')
  const fields = { title, type }
  const [child, extra] = nodes

  if (type === 'text') return { ...fields, content: body }
  if ((type === 'map' || type === 'contacts') && !child) return { ...fields, ...attributes }
  if (type === 'code' && !extra && child?.type === 'code') {
    const raw = sourceOf(source, child)
    const ticks = /^ {0,3}(`{3,}|~{3,})/.exec(raw)?.[1]
    if (child.meta || (child.lang && Object.hasOwn(attributes, 'lang'))) throw new Error('Укажите язык кода один раз.')
    if (!ticks || !new RegExp(`\\n {0,3}${ticks}${ticks[0]}*[ \\t]*$`).test(raw)) throw new Error('Закройте ограду кода.')
    return { ...fields, code: child.value, ...(child.lang ? { lang: child.lang } : attributes) }
  }
  if (type === 'table' || type === 'services') {
    if (!child && type === 'table') return { ...fields, headers: [], rows: [] }
    if (!child && type === 'services') return { ...fields, items: [] }
    if (!extra && child?.type === 'table') {
      const [headers, ...rows] = tableRows(source, child, type === 'services')
      if (type === 'table') return { ...fields, headers, rows }
      const keys = headers.map((header) => Object.hasOwn(serviceColumns, header ?? '') ? serviceColumns[header as keyof typeof serviceColumns] : undefined)
      if (keys.includes(undefined) || !keys.includes('title') || new Set(keys).size !== keys.length) {
        throw new Error('Проверьте столбцы таблицы услуг. Название обязательно.')
      }
      const items = rows.flatMap((row, index) => {
        if (row.length === keys.length) {
          return [Object.fromEntries(row.flatMap((value, i) => value === undefined ? [] : [[keys[i], value]]))]
        }
        const message = `Проверьте ширину строки услуг №${index + 1}.`
        if (!recover) throw new Error(message)
        recover(message)
        return []
      })
      return { ...fields, items }
    }
  }
  if ((type === 'hours' || type === 'amenities') && (!child || (!extra && child.type === 'list' && !child.ordered))) {
    const lines = child?.type === 'list' ? listParagraphs(child) : []
    if (type === 'hours') return { ...fields, lines: lines.map(plain) }
    const items = lines.map(([item, extra]) => {
      if (item?.type !== 'textDirective' || item.name !== 'amenity' || extra) {
        throw new Error('Укажите каждый пункт удобств как :amenity[идентификатор].')
      }
      const raw = sourceOf(source, item)
      checkAttributes(raw.slice(raw.indexOf(']') + 1), ['text'])
      return { ...item.attributes, key: plain(item.children) }
    })
    return { ...fields, items }
  }
  if (type === 'reviews') {
    const items: unknown[] = []
    for (let i = 0; i < nodes.length; i++) {
      const metadata = nodes[i]
      const quote = nodes[i + 1]
      try {
        const paired = metadata.type === 'leafDirective' && metadata.name === 'review' && quote?.type === 'blockquote'
        if (paired) i++
        items.push(readReview(source, metadata, paired ? sourceOf(source, quote) : '', Boolean(recover)))
      } catch (error) {
        if (!recover) throw error
        recover((error as Error).message, metadata)
      }
    }
    return { ...fields, items }
  }
  const item = itemDirectives[type as keyof typeof itemDirectives]
  if (item) return { ...fields, items: nodes.flatMap((child, index) => {
    try {
      if (child.type !== 'containerDirective' || child.name !== item.name) throw new Error(`Ожидается директива ${item.name}.`)
      const entry = block(source, child, recover ? undefined : item.attributes)
      if (type === 'cards' && entry.body && Object.hasOwn(entry.attributes, 'description')) throw new Error('Укажите описание карточки один раз.')
      if (entry.title === undefined) throw new Error('Проверьте заголовок вложенной директивы.')
      return [{ ...entry.attributes, title: entry.title,
        ...(type !== 'cards' || entry.body ? { [item.body]: entry.body } : {}) }]
    } catch (error) {
      if (!recover) throw error
      recover(`Элемент №${index + 1}: ${(error as Error).message}`)
      return []
    }
  }) }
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
  function lostReview(node: Node) {
    if (node.type !== 'leafDirective' || node.name !== 'review') return
    const author = node.attributes?.author
    losses.push({ message: `Не восстановлен отзыв${author ? ` «${author}»` : ''} (строка ${node.position?.start.line ?? 1}).` })
  }
  let header: Record<string, unknown> = {}
  const hasHeader = first?.type === 'containerDirective' && first.name === 'header'
  if (hasHeader) {
    parts.push(sourceOf(source, first))
    try {
      header = headerFields(source, first, recovering)
    } catch (error) {
      errors.push(`Шапка: ${(error as Error).message}`)
    }
  } else errors.push('Начните сайт с директивы :::header.')
  let sectionIndex = -1
  for (let index = hasHeader ? 1 : 0; index < nodes.length; index++) {
    const node = nodes[index]
    if (node.type === 'containerDirective' && node.name !== 'header') sectionIndex++
    try {
      if (node.type !== 'containerDirective' || node.name === 'header') throw new Error('Ожидается секция, начинающаяся с :::тип.')
      const section = sectionFields(source, node, recovering ? (message, item) => {
        errors.push(`Строка ${node.position?.start.line ?? 1}: ${message}`)
        if (item) lostReview(item)
      } : undefined)
      // remark может включить лишние строки ::: в ленивое продолжение цитаты.
      // Присоединяем только соседнюю пару ::review + цитата с явной конечной оградой.
      if (recovering && node.name === 'reviews' && 'items' in section && Array.isArray(section.items)) {
        const [metadata, quote, closer] = nodes.slice(index + 1, index + 4)
        if (metadata?.type === 'leafDirective' && metadata.name === 'review' && quote?.type === 'blockquote') {
          const raw = sourceOf(source, quote)
          const text = raw.replace(/(?:\r?\n:::[ \t]*)+$/, '')
          const separate = closer?.type === 'paragraph' && /^:::[ \t]*(?:\r?\n:::[ \t]*)*$/.test(sourceOf(source, closer))
          if (text !== raw || separate) {
            try {
              section.items.push(readReview(source, metadata, text, true))
              errors.push(`Строка ${metadata.position?.start.line ?? 1}: отзыв восстановлен после преждевременной ограды.`)
              index += separate ? 3 : 2
            } catch {
              // Следующий шаг обхода сообщит о потерянном отзыве.
            }
          }
        }
      }
      sections.push(section)
      parts.push(sourceOf(source, node))
    } catch (error) {
      errors.push(`Строка ${node.position?.start.line ?? 1}: ${(error as Error).message}`)
      const text = recovering && recoverSectionText(source, node)
      if (text) {
        sections.push(text)
        parts.push(sourceOf(source, node))
      } else if (recovering) {
        lostReview(node)
        if (node.type === 'containerDirective' && node.name !== 'header') {
          const title = /^:{3,}[\w-]*\s*\[([^\]]*)\]/.exec(sourceOf(source, node))?.[1]
          losses.push({
            field: `sections[${sectionIndex}]`,
            message: `Не восстановлена секция${title ? ` «${title}»` : ''} (${node.name}).`,
          })
        }
      }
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
    if (issue.code === 'invalid_union' && issue.path.at(-1) === 'type') {
      throw new Error(`Раздел ${Number(issue.path[1]) + 1}: неизвестный тип.`)
    }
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

function attrs(fields: Record<string, string | undefined>) {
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

export function serializeHeader({ sections: _, name, title, links, contacts, ...fields }: DocumentJson | (Header & { sections?: never })) {
  const body = [`# ${inline(name)}`]
  if (title) body.push(inline(title))
  if (links) body.push(links.length ? links.map(({ label, url, icon }) =>
    `- [${inline(label)}](<${url.replace(/[&<>\\\r\n\t]/g, entity)}>${icon === undefined ? '' : ` "${icon}"`})`).join('\n') : '::links')
  if (contacts) body.push(`::contacts${attrs(contacts)}`)
  return enclose(`header${attrs({ ...fields, title: title === '' ? title : undefined })}`, body.join('\n\n'))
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
    case 'map': return enclose(opening + attrs({ address: section.address }), '')
    case 'code': {
      const lang = section.lang
      const ordinary = lang === undefined || /^[\w+#.-]+$/.test(lang)
      let size = 3
      for (const [run] of section.code.matchAll(/`+/g)) size = Math.max(size, run.length + 1)
      const ticks = '`'.repeat(size)
      const separator = section.code.endsWith('\r') ? '\r\n' : '\n'
      return enclose(opening + attrs({ lang: ordinary ? undefined : lang }),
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
      `- :amenity[${inline(key)}]${attrs({ text })}`).join('\n'))
    case 'cards': return enclose(opening, section.items.map(({ title, description, ...fields }) =>
      enclose(`card[${inline(title)}]${attrs({ ...fields, description: description === '' ? '' : undefined })}`, description ?? '')).join('\n\n'))
    case 'reviews': return enclose(opening, section.items.map(({ text, ...fields }) =>
      `::review${attrs(fields)}\n> ${text.replace(/\r\n|[\r\n]/g, '$&> ')}`).join('\n\n'))
    case 'accordion': return enclose(opening, section.items.map(({ title, content }) =>
      enclose(`question[${inline(title)}]`, content)).join('\n\n'))
  }
}

export function serializeDsl(document: DocumentJson) {
  return [serializeHeader(document), ...document.sections.map(serializeSection)].join('\n\n') + '\n'
}
