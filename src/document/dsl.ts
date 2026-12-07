import { unified } from 'unified'
import remarkParse from 'remark-parse'
import remarkDirective from 'remark-directive'
import remarkFrontmatter from 'remark-frontmatter'
import remarkGfm from 'remark-gfm'
import { parseDocument, stringify } from 'yaml'
import { storedDocumentSchema, type DocumentJson, type SectionJson } from './schema/document.ts'

const markdown = unified().use(remarkParse).use(remarkDirective).use(remarkFrontmatter).use(remarkGfm)
type Header = Omit<DocumentJson, 'sections'>
type Node = ReturnType<typeof markdown.parse>['children'][number]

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

function fencedBody(source: string, opening: RegExp, closing: RegExp) {
  const start = opening.exec(source)
  const end = closing.exec(source)
  if (!start || !end) throw new Error('Проверьте открывающую и закрывающую строки блока.')
  return source.slice(start[0].length, end.index)
}

function sectionFields(source: string, node: Extract<Node, { type: 'containerDirective' }>) {
  const block = sourceOf(source, node)
  const fence = /^:+/.exec(block)?.[0]
  if (!fence) throw new Error('Начните секцию с ::: и её типа.')
  if (node.children.some((child) => child.type === 'containerDirective' &&
    sourceOf(source, child).startsWith(fence))) {
    throw new Error('Закройте предыдущую секцию перед началом следующей.')
  }
  const body = fencedBody(block, new RegExp(`^${fence}${node.name}[ \\t]*\\r?\\n`),
    new RegExp(`\\r?\\n${fence}:*[ \\t]*$`))

  // Одна строка YAML с title, пустая строка, затем обычный Markdown.
  const native = /^(title:[^\r\n]*)\r?\n\r?\n([\s\S]*)$/.exec(body)
  if (native && ['text', 'table', 'code'].includes(node.name)) {
    const [, metadata, content] = native
    const fields = yaml(metadata)
    if (node.name === 'text') return { ...fields, type: node.name, content }
    const [child, extra] = markdown.parse(content).children
    if (!extra && child?.type === 'code' && node.name === 'code') {
      const code = sourceOf(content, child)
      const ticks = /^ {0,3}(`{3,}|~{3,})/.exec(code)?.[1]
      if (child.meta) throw new Error('В ограде кода укажите только язык.')
      if (ticks && new RegExp(`\\n {0,3}${ticks}${ticks[0]}*[ \\t]*$`).test(code)) {
        return { ...fields, type: node.name, code: child.value, ...(child.lang ? { lang: child.lang } : {}) }
      }
      throw new Error('Закройте ограду программного кода.')
    }
    if (!extra && child?.type === 'table' && node.name === 'table') {
      const [headers, ...rows] = child.children.map((row) => row.children.map(({ children }) => {
        if (!children.length) return ''
        return content.slice(children[0].position?.start.offset, children.at(-1)?.position?.end.offset).replace(/\\\|/g, '|')
      }))
      return { ...fields, type: node.name, headers, rows }
    }
    throw new Error(node.name === 'table' ? 'Ожидается одна таблица Markdown.' : 'Ожидается один блок кода Markdown.')
  }

  const fields = yaml(body)
  if (Object.hasOwn(fields, 'type')) throw new Error('Тип секции задаётся после :::.')
  return { ...fields, type: node.name }
}

export function readDsl(source: string) {
  const nodes = markdown.parse(source).children
  const first = nodes[0]
  const errors: string[] = []
  const sections: unknown[] = []
  const parts: string[] = []
  let header: Record<string, unknown> = {}
  if (first?.type !== 'yaml') errors.push('Начните сайт с шапки YAML между строками ---.')
  else {
    const block = sourceOf(source, first)
    parts.push(block)
    try {
      header = yaml(block.slice(block.indexOf('\n') + 1, block.lastIndexOf('\n')))
      if (Object.hasOwn(header, 'sections')) throw new Error('Добавляйте секции после шапки.')
    } catch (error) {
      errors.push(`Шапка: ${(error as Error).message}`)
    }
  }
  for (const node of first?.type === 'yaml' ? nodes.slice(1) : nodes) {
    try {
      if (node.type !== 'containerDirective') throw new Error('Ожидается секция, начинающаяся с :::тип.')
      sections.push(sectionFields(source, node))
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
  return `---\n${stringify(header, { lineWidth: 0 })}---`
}

const blockYaml = { lineWidth: 0, defaultStringType: 'QUOTE_DOUBLE', defaultKeyType: 'PLAIN' } as const

export function serializeSection({ type, ...fields }: SectionJson): string {
  const body = type === 'text' && 'content' in fields && !fields.content.includes('\r')
    ? `${stringify({ title: fields.title }, blockYaml)}\n${fields.content}`
    : stringify(fields, blockYaml).slice(0, -1)
  let size = 3
  for (const [, run] of body.matchAll(/^ {0,3}(:{3,})/gm)) size = Math.max(size, run.length + 1)
  const fence = ':'.repeat(size)
  return `${fence}${type}\n${body}\n${fence}`
}

export function serializeDsl(document: DocumentJson) {
  return [serializeHeader(document), ...document.sections.map(serializeSection)].join('\n\n') + '\n'
}
