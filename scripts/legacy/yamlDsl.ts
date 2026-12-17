import { unified } from 'unified'
import remarkParse from 'remark-parse'
import remarkDirective from 'remark-directive'
import remarkGfm from 'remark-gfm'
import remarkStringify from 'remark-stringify'
import { parseDocument, stringify } from 'yaml'
import { headerSchema } from '../../src/document/schema/header.ts'
import { sectionSchema, storedDocumentSchema, type DocumentJson, type SectionJson } from '../../src/document/schema/document.ts'

export const markdown = unified().use(remarkParse).use(remarkDirective).use(remarkGfm)
const markdownWriter = unified().use(remarkGfm, { tablePipeAlign: false }).use(remarkStringify, { bullet: '-' })
type Header = Omit<DocumentJson, 'sections'>
type Node = ReturnType<typeof markdown.parse>['children'][number]
const headerAttributes = headerSchema.omit({ name: true, title: true, links: true, contacts: true }).shape
const sectionTypes = new Set<string>(sectionSchema.options.map(({ shape }) => shape.type.value))

function yaml(source: string): Record<string, unknown> {
  const parsed = parseDocument(source)
  const issue = parsed.errors[0] ?? parsed.warnings[0]
  if (issue) throw new Error(issue.message.trim())
  const value: unknown = parsed.toJS({ maxAliasCount: 0 })
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Ожидаются поля YAML.')
  return value as Record<string, unknown>
}

function sourceOf(source: string, node: Node) {
  return source.slice(node.position?.start.offset, node.position?.end.offset)
}

type Directive = Extract<Node, { type: 'containerDirective' }>

function block(source: string, node: Directive) {
  const raw = sourceOf(source, node)
  const fence = /^:+/.exec(raw)?.[0]
  const end = fence && new RegExp(`\\r?\\n${fence}:*[ \\t]*$`).exec(raw)
  if (!fence || !end) throw new Error('Проверьте открывающую и закрывающую строки блока.')
  if (node.children.some((child) => child.type === 'containerDirective' && sourceOf(source, child).startsWith(fence))) {
    throw new Error('Закройте предыдущую секцию перед началом следующей.')
  }

  const [first, ...rest] = node.children
  const label = first?.type === 'paragraph' && first.data?.directiveLabel ? first : undefined
  const opening = raw.slice(0, raw.indexOf('\n')).trimEnd()
  const afterLabel = label?.position?.end.offset
  const suffix = opening.slice(afterLabel === undefined
    ? fence.length + node.name.length
    : afterLabel - (node.position?.start.offset ?? 0))
  const attributes = node.attributes ?? {}
  if (suffix) {
    // remark применяет последнее значение повторного атрибута. Проверяем исходные имена до Zod.
    const token = /[ \t]*([a-zA-Z][\w-]*)=(?:"[^"]*"|'[^']*')(?=[ \t]|$)/y
    const keys = new Set<string>()
    const content = suffix.slice(1, -1).trimEnd()
    if (!suffix.startsWith('{') || !suffix.endsWith('}')) throw new Error('Повреждены атрибуты директивы.')
    while (token.lastIndex < content.length) {
      const match = token.exec(content)
      if (!match) throw new Error('Запишите атрибут в виде имя="значение".')
      if (keys.has(match[1])) throw new Error(`Повторный атрибут ${match[1]}.`)
      keys.add(match[1])
    }
  }
  return { body: raw.slice(raw.indexOf('\n') + 1, end.index), label, nodes: label ? rest : node.children, attributes }
}

function plain(children: readonly { type: string }[]) {
  return children.map((child) => {
    if (child.type !== 'text' || !('value' in child) || typeof child.value !== 'string') {
      throw new Error('Ожидается обычный текст. Для буквальных знаков Markdown используйте экранирование.')
    }
    return child.value
  }).join('')
}

function headerFields(source: string, node: Directive, recoverFields: boolean) {
  const { body, label, nodes, attributes } = block(source, node)
  const [name, ...bodyNodes] = nodes
  if (label) throw new Error('Название сайта задаётся внутри header.')
  for (const key of Object.keys(attributes)) {
    if (!recoverFields && !Object.hasOwn(headerAttributes, key)) throw new Error(`Неизвестный атрибут шапки ${key}.`)
  }
  if (name?.type === 'heading' && name.depth === 1) {
    const title = bodyNodes[0]?.type === 'paragraph' ? bodyNodes[0] : undefined
    const [list, extra] = title ? bodyNodes.slice(1) : bodyNodes
    if (extra || (list && (list.type !== 'list' || list.ordered))) {
      throw new Error('После названия ожидаются необязательные абзац описания и список ссылок.')
    }
    const links = list?.children.map(({ children, checked }) => {
      const [paragraph] = children
      const link = paragraph?.type === 'paragraph' && paragraph.children.length === 1 && paragraph.children[0]
      if (checked != null || children.length !== 1 || !link || link.type !== 'link' || link.title != null) {
        throw new Error('Каждый пункт списка шапки должен содержать одну ссылку без всплывающей подписи.')
      }
      return { label: plain(link.children), url: link.url }
    })
    return { ...attributes, name: plain(name.children),
      ...(title?.type === 'paragraph' ? { title: plain(title.children) } : {}),
      ...(links ? { links } : {}) }
  }
  if (Object.keys(attributes).length) throw new Error('Добавьте заголовок # или укажите все поля в YAML внутри header.')
  const fields = yaml(body)
  if (Object.hasOwn(fields, 'sections')) throw new Error('Добавляйте секции после шапки.')
  return fields
}

function tableRows(source: string, node: Extract<Node, { type: 'table' }>) {
  return node.children.map((row) => row.children.map(({ children }) => children.length
    ? source.slice(children[0].position?.start.offset, children.at(-1)?.position?.end.offset).replace(/\\\|/g, '|')
    : ''))
}

const serviceColumns = { Название: 'title', Цена: 'price', Длительность: 'duration', Описание: 'description' } as const

function sectionFields(source: string, node: Directive, recoverRow?: (index: number) => void) {
  const { body, label, nodes, attributes } = block(source, node)
  const type = node.name
  if (label && !sectionTypes.has(type)) throw new Error(`Неизвестный тип секции ${type}.`)
  for (const key of Object.keys(attributes)) {
    if (type !== 'map' || key !== 'address' || !label) throw new Error(`Неизвестный атрибут секции ${key}.`)
  }
  const native = /^(title:[^\r\n]*)\r?\n\r?\n([\s\S]*)$/.exec(body)
  if (label || (native && ['text', 'table', 'code'].includes(type))) {
    const fields = label ? { title: plain(label.children) } : yaml(native![1])
    const content = label ? body : native![2]
    const [child, extra] = label ? nodes : markdown.parse(content).children
    if (type === 'text') return { ...fields, type, content }
    if (type === 'code' && !extra && child?.type === 'code') {
      const code = sourceOf(label ? source : content, child)
      const ticks = /^ {0,3}(`{3,}|~{3,})/.exec(code)?.[1]
      if (child.meta) throw new Error('В ограде кода укажите только язык.')
      if (ticks && new RegExp(`\\n {0,3}${ticks}${ticks[0]}*[ \\t]*$`).test(code)) {
        return { ...fields, type, code: child.value, ...(child.lang ? { lang: child.lang } : {}) }
      }
      throw new Error('Закройте ограду программного кода.')
    }
    if ((type === 'table' || type === 'services') && !extra && child?.type === 'table') {
      const [headers, ...rows] = tableRows(label ? source : content, child)
      if (type === 'table') return { ...fields, type, headers, rows }
      const keys = headers.map((header) => Object.hasOwn(serviceColumns, header) ? serviceColumns[header as keyof typeof serviceColumns] : undefined)
      if (keys.includes(undefined) || !keys.includes('title') || new Set(keys).size !== keys.length ||
        (!recoverRow && rows.some((row) => row.length !== keys.length || !row[keys.indexOf('title')]))) {
        throw new Error('Проверьте столбцы и ширину таблицы услуг. Название обязательно.')
      }
      const items = rows.flatMap((row, index) => {
        if (row.length !== keys.length || !row[keys.indexOf('title')]) {
          recoverRow?.(index)
          return []
        }
        return [Object.fromEntries(row.flatMap((value, index) => value ? [[keys[index], value]] : []))]
      })
      return { ...fields, type, items }
    }
    if (type === 'hours' && !extra && child?.type === 'list' && !child.ordered) {
      const lines = child.children.map(({ children, checked }) => {
        if (checked != null || children.length !== 1 || children[0].type !== 'paragraph') {
          throw new Error('Запишите каждую строку расписания отдельным пунктом списка.')
        }
        const line = plain(children[0].children)
        if (line.includes('\n') || line.includes('\r')) throw new Error('Пункт расписания должен занимать одну строку.')
        return line
      })
      return { ...fields, type, lines }
    }
    if (!child && (type === 'map' || type === 'contacts')) return { ...fields, type, ...attributes }
    throw new Error(`Проверьте тело секции ${type}. Для полей YAML уберите заголовок в квадратных скобках.`)
  }

  const fields = yaml(body)
  if (Object.hasOwn(fields, 'type')) throw new Error('Тип секции задаётся после :::.')
  return { ...fields, type }
}

export function readDsl(source: string, recovering = false) {
  const nodes = markdown.parse(source).children
  const first = nodes[0]
  const errors: string[] = []
  const sections: unknown[] = []
  const parts: string[] = []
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
  for (const node of hasHeader ? nodes.slice(1) : nodes) {
    try {
      if (node.type !== 'containerDirective' || node.name === 'header') throw new Error('Ожидается секция, начинающаяся с :::тип.')
      sections.push(sectionFields(source, node, recovering ? (index) => {
        errors.push(`Строка ${node.position?.start.line ?? 1}: не восстановлена строка услуг №${index + 1}.`)
      } : undefined))
      parts.push(sourceOf(source, node))
    } catch (error) {
      errors.push(`Строка ${node.position?.start.line ?? 1}: ${(error as Error).message}`)
    }
  }
  return { raw: { ...header, sections }, parts, errors }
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
  if (!result.data.name.trim()) throw new Error('Укажите название сайта в поле name.')
  return { document: result.data, parts }
}

export function serializeHeader({ sections: _, ...header }: DocumentJson | (Header & { sections?: never })) {
  const { name, title, ...fields } = header
  if (typeof name === 'string' && Object.values(fields).every((value) => value === undefined) &&
    /^[\p{L}\p{N} «».,–—-]+$/u.test(name) && name.trim() === name &&
    (title === undefined || /^\p{L}[\p{L}\p{N} «».,–—-]*$/u.test(title) && title.trim() === title)) {
    return enclose('header', `# ${name}${title === undefined ? '' : `\n\n${title}`}`)
  }
  return enclose('header', stringify(header, blockYaml).slice(0, -1))
}

const blockYaml = { lineWidth: 0, defaultStringType: 'QUOTE_DOUBLE', defaultKeyType: 'PLAIN' } as const

const textNode = (value: string) => ({ type: 'text' as const, value })

function markdownTable(rows: string[][]): Node {
  return {
    type: 'table',
    children: rows.map((row) => ({
      type: 'tableRow',
      children: row.map((value) => ({ type: 'tableCell', children: [textNode(value)] })),
    })),
  }
}

function shortBody(section: SectionJson): Node | undefined {
  switch (section.type) {
    case 'table':
      return section.headers.length ? markdownTable([section.headers, ...section.rows]) : undefined
    case 'services': {
      const columns = Object.entries(serviceColumns).filter(([, key]) =>
        key === 'title' || section.items.some((item) => item[key] !== undefined))
      return markdownTable([columns.map(([label]) => label), ...section.items.map((item) =>
        columns.map(([, key]) => item[key] ?? ''))])
    }
    case 'hours':
      return {
        type: 'list',
        ordered: false,
        spread: false,
        children: section.lines.map((line) => ({
          type: 'listItem',
          spread: false,
          children: [{ type: 'paragraph', children: [textNode(line)] }],
        })),
      }
    case 'code':
      return { type: 'code', lang: section.lang, value: section.code }
  }
}

export function serializeSection(section: SectionJson): string {
  const { type, ...fields } = section
  if (typeof fields.title === 'string' && /^[\p{L}\p{N} «».,–—-]*$/u.test(fields.title) && fields.title.trim() === fields.title) {
    const opening = `${type}[${fields.title}]`
    if (section.type === 'text' && !section.content.includes('\r')) return enclose(opening, section.content)

    const original = sectionSchema.safeParse(section)
    const body = original.success && shortBody(original.data)
    if (body) {
      // Краткая форма допустима, только если текущий парсер возвращает те же поля.
      try {
        const candidate = enclose(opening, markdownWriter.stringify({ type: 'root', children: [body] }).slice(0, -1))
        const [node, extra] = markdown.parse(candidate).children
        if (!extra && node?.type === 'containerDirective') {
          const restored = sectionSchema.parse(sectionFields(candidate, node))
          if (JSON.stringify(restored) === JSON.stringify(original.data)) return candidate
        }
      } catch {
        // Представление YAML сохраняет данные, которые Markdown нормализует.
      }
    }
  }
  return enclose(type, stringify(fields, blockYaml).slice(0, -1))
}

function enclose(type: string, body: string) {
  let size = 3
  for (const [, run] of body.matchAll(/^ {0,3}(:{3,})/gm)) size = Math.max(size, run.length + 1)
  const fence = ':'.repeat(size)
  return `${fence}${type}\n${body}\n${fence}`
}

export function serializeDsl(document: DocumentJson) {
  return [serializeHeader(document), ...document.sections.map(serializeSection)].join('\n\n') + '\n'
}
