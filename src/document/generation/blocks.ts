import { parseDocument } from 'yaml'
import { markdown, readDsl, serializeSection } from '../dsl.ts'
import { AMENITIES } from '../schema/amenities.ts'
import { BLOCKS } from '../schema/blocks.ts'
import { headerSchema } from '../schema/header.ts'
import { sectionSchema } from '../schema/document.ts'
import { validateSection, type Diagnostic } from '../validate.ts'
import { responseIssue, schemaDiagnostics } from './diagnostics.ts'
import { coerceTextScalars } from './normalize.ts'

type Node = ReturnType<typeof markdown.parse>['children'][number]
const SYNTHETIC_HEADER = ':::header\nname: Проверка\n:::'

export interface DslBlock {
  kind: 'header' | 'section'
  name: string
  source: string
  start: number
  end: number
  /** Индекс секции; у шапки — -1. */
  index: number
}

export interface DslLayout {
  header?: DslBlock
  sections: DslBlock[]
  /** Верхнеуровневый текст вне директив: его нельзя безопасно заменить по смещению. */
  extras: string[]
}

export interface BlockIssue {
  block: DslBlock
  issues: Diagnostic[]
}

export function splitDsl(source: string): DslLayout {
  const nodes = markdown.parse(source).children
  const headerNode = nodes[0]?.type === 'containerDirective' && nodes[0].name === 'header' ? nodes[0] : undefined
  const header = headerNode ? blockOf(source, headerNode, -1) : undefined
  const sections: DslBlock[] = []
  const extras: string[] = []

  for (const node of nodes) {
    if (node === headerNode) continue
    if (node.type === 'containerDirective' && node.name !== 'header') {
      sections.push(blockOf(source, node, sections.length))
    } else if (node.type !== 'containerDirective') {
      extras.push(sourceOf(source, node))
    }
  }
  return { header, sections, extras }
}

/** Блоки с ошибками грамматики, схемы или проверки раздела. */
export function inspectDsl(source: string): { layout: DslLayout; invalid: BlockIssue[] } {
  const layout = splitDsl(source)
  const headerIssues = layout.header ? blockIssues(layout.header) : []
  const context = layout.header && !headerIssues.length ? layout.header.source : SYNTHETIC_HEADER
  const invalid: BlockIssue[] = []
  if (layout.header && headerIssues.length) invalid.push({ block: layout.header, issues: headerIssues })
  for (const block of layout.sections) {
    const issues = blockIssues(block, context)
    if (issues.length) invalid.push({ block, issues })
  }
  return { layout, invalid }
}

/**
 * Повреждение локализуется, только если шапка цела и нет текста вне директив.
 * Ошибку самой шапки надёжнее исправлять полным повтором: она задаёт сайт целиком.
 */
export function canRepair(layout: DslLayout, invalid: BlockIssue[]): boolean {
  return Boolean(layout.header) && !layout.extras.some((extra) => extra.trim()) &&
    invalid.length > 0 && invalid.every(({ block }) => block.kind === 'section')
}

export function buildBlockRepairRequest(
  description: string,
  header: DslBlock,
  invalid: BlockIssue[],
): string {
  const lines = [
    `Описание бизнеса:\n${description}`,
    'Исправь только перечисленные блоки Markdown DSL. Остальные блоки не возвращай и не переписывай.',
    `Шапка сайта (контекст, не меняй):\n${header.source}`,
  ]
  for (const [index, item] of invalid.entries()) {
    lines.push(`Блок ${index + 1}. Твой ответ:\n${item.block.source}`)
    lines.push(`Ошибки:\n${item.issues.slice(0, 8).map(({ message, section }) =>
      `- ${section === undefined ? '' : `Раздел №${section + 1}: `}${message}`).join('\n')}`)
  }
  lines.push(
    'Верни только эти блоки в том же порядке, каждый целиком в директиве :::... . ' +
    'Сохрани все факты, цены, контакты, текст и структуру. Не добавляй новых сведений. ' +
    'Если специализированный блок не удаётся исправить, верни его содержание как :::text[Заголовок] ' +
    'с обычным текстом, без YAML и без сырых полей.',
  )
  return lines.join('\n\n')
}

/**
 * Ответ на точечный ремонт: только ожидаемые блоки, в исходном порядке.
 * Для одной шапки лишние секции безопасно игнорируются.
 */
export function parseBlockRepairs(output: string, expected: readonly BlockIssue[]): string[] | null {
  const layout = splitDsl(stripFence(output.trim()))
  const wantedHeader = expected.some(({ block }) => block.kind === 'header')
  if (wantedHeader && expected.length === 1) {
    return layout.header ? [layout.header.source] : null
  }

  const found: DslBlock[] = []
  if (wantedHeader) {
    if (!layout.header) return null
    found.push(layout.header)
  }
  found.push(...layout.sections)
  if (found.length !== expected.length) return null

  const result: string[] = []
  for (const [index, block] of found.entries()) {
    const original = expected[index].block
    if (block.kind !== original.kind) return null
    if (block.kind === 'section' && block.name !== original.name && block.name !== 'text') return null
    result.push(block.source)
  }
  return result
}

/**
 * Ремонт не должен терять уже сгенерированные факты. Достаточно проверить
 * числа, ссылки, почту и имена пользователей: они однозначны и не зависят
 * от выбранной формы блока.
 */
export function preservesBlockFacts(original: string, replacement: string): boolean {
  const digits = new Set(original.match(/\d{2,}/g) ?? [])
  const links = new Set((original.match(/https?:\/\/[^\s)\]>"']+|[\w.+-]+@[\w.-]+\.\w+|(?<![\w/])@[A-Za-z0-9_]{3,}/gi) ?? [])
    .map((link) => link.toLowerCase()))
  if (!digits.size && !links.size) return true
  const compact = replacement.replace(/[\s\-–—()]/g, '')
  if ([...digits].some((value) => !compact.includes(value))) return false
  const lower = replacement.toLowerCase()
  return [...links].every((link) => lower.includes(link))
}

export function mergeBlockRepairs(
  source: string,
  invalid: readonly BlockIssue[],
  replacements: readonly string[],
): string | null {
  if (invalid.length !== replacements.length) return null
  const pairs = invalid.map((item, index) => ({
    start: item.block.start,
    end: item.block.end,
    source: replacements[index],
  })).sort((left, right) => right.start - left.start)

  let result = source
  for (const pair of pairs) {
    if (pair.start < 0 || pair.end < pair.start || pair.end > result.length) return null
    result = result.slice(0, pair.start) + pair.source + result.slice(pair.end)
  }
  return result
}

/**
 * Последний безопасный шаг для локализованного блока: представить его данные
 * обычным текстом. Сырой YAML и служебные поля в текст не попадают.
 */
export function downgradeInvalidSections(
  source: string,
  invalid: readonly BlockIssue[],
): { source: string; codes: string[] } | null {
  if (invalid.some(({ block }) => block.kind === 'header')) return null
  const replacements: string[] = []
  for (const { block } of invalid) {
    const text = blockToText(block)
    if (text === null) return null
    replacements.push(text)
  }
  const merged = mergeBlockRepairs(source, invalid, replacements)
  return merged ? { source: merged, codes: ['section-downgraded'] } : null
}

function blockIssues(block: DslBlock, context = SYNTHETIC_HEADER): Diagnostic[] {
  if (block.kind === 'header') {
    const parsed = readDsl(block.source)
    if (parsed.errors.length) return parsed.errors.map((message) => responseIssue('dsl-syntax', message))
    const header = Object.fromEntries(Object.entries(parsed.raw).filter(([key]) => key !== 'sections'))
    const checked = headerSchema.safeParse(coerceTextScalars(header).value)
    return checked.success ? [] : schemaDiagnostics(checked.error.issues, 'dsl-schema')
  }

  const parsed = readDsl(`${context}\n\n${block.source}`)
  if (parsed.errors.length) return parsed.errors.map((message) => responseIssue('dsl-syntax', message))
  const section = parsed.raw.sections.at(-1)
  if (!section) return [responseIssue('dsl-syntax', 'Не удалось прочитать раздел.')]
  const checked = sectionSchema.safeParse(coerceTextScalars(section).value)
  if (!checked.success) return schemaDiagnostics(checked.error.issues, 'dsl-schema')
  return validateSection(checked.data, block.index).filter(({ severity }) => severity === 'error')
}

const FIELD_LABELS: Readonly<Record<string, string>> = {
  title: 'Название', description: 'Описание', price: 'Цена', duration: 'Длительность',
  address: 'Адрес', city: 'Город', phone: 'Телефон', email: 'Почта', author: 'Автор',
  text: 'Текст', content: 'Содержание', date: 'Дата', rating: 'Оценка',
  headers: 'Столбцы', rows: 'Строки', lines: 'Строки', items: 'Элементы',
  lang: 'Язык', code: 'Код', url: 'Ссылка', link: 'Ссылка', tags: 'Метки',
  key: 'Удобство', label: 'Подпись', address_note: 'Адрес',
}

function blockToText(block: DslBlock): string | null {
  const { body, label } = blockParts(block.source)
  const data = parseBody(body)
  // Неразобранное тело нельзя показывать как текст: это опубликует сырой YAML.
  if (body.trim() && data === undefined) return null
  const title = blockTitle(data, label, block.name)
  const content = bodyToMarkdown(data, body)
  if (!content.trim()) return block.name === 'map' || block.name === 'contacts' ? '' : null
  return serializeSection({ type: 'text', title, content })
}

function blockParts(source: string) {
  const newline = source.indexOf('\n')
  const opening = newline < 0 ? source : source.slice(0, newline)
  const closing = /\r?\n(:{3,})[ \t]*$/.exec(source)
  const body = newline < 0 ? '' : source.slice(newline + 1, closing?.index ?? source.length)
  return { body, label: /\[([^\]]*)\]/.exec(opening)?.[1]?.trim() }
}

function parseBody(body: string): unknown {
  if (!body.trim()) return undefined
  const parsed = parseDocument(body)
  if (parsed.errors.length) return undefined
  try {
    return parsed.toJS({ maxAliasCount: 0 })
  } catch {
    return undefined
  }
}

function blockTitle(data: unknown, label: string | undefined, name: string): string {
  if (data && typeof data === 'object' && !Array.isArray(data)) {
    const title = scalar((data as Record<string, unknown>).title)
    if (title?.trim()) return title.trim()
  }
  if (label) return label
  return BLOCKS[name as keyof typeof BLOCKS]?.label ?? 'Дополнительно'
}

function bodyToMarkdown(data: unknown, body: string): string {
  if (!data || typeof data !== 'object') return body.trim()
  if (Array.isArray(data)) return data.map(itemToMarkdown).filter(Boolean).join('\n')
  return mapToMarkdown(data as Record<string, unknown>)
}

function mapToMarkdown(data: Record<string, unknown>): string {
  if (Array.isArray(data.items)) return data.items.map(itemToMarkdown).filter(Boolean).join('\n')
  if (Array.isArray(data.lines)) return data.lines.map((line) => scalar(line)).filter(Boolean)
    .map((line) => `- ${line}`).join('\n')
  if (Array.isArray(data.headers) && Array.isArray(data.rows)) return renderTable(data.headers, data.rows)
  if (typeof data.content === 'string') return data.content
  if (typeof data.code === 'string') return renderCode(data.code, scalar(data.lang) ?? '')

  const lines: string[] = []
  for (const [key, value] of Object.entries(data)) {
    if (key === 'title' || key === 'type') continue
    const rendered = renderValue(value)
    if (rendered) lines.push(`- **${FIELD_LABELS[key] ?? key}:** ${rendered}`)
  }
  return lines.join('\n')
}

function itemToMarkdown(value: unknown): string {
  if (typeof value === 'string') return `- ${value}`
  if (!value || typeof value !== 'object' || Array.isArray(value)) return ''
  const item = value as Record<string, unknown>
  const key = scalar(item.key)
  if (key) {
    const label = AMENITIES[key as keyof typeof AMENITIES]?.label ?? key
    const text = scalar(item.text)
    return `- ${label}${text ? ` — ${text}` : ''}`
  }

  const title = scalar(item.title)
  const author = scalar(item.author)
  const text = scalar(item.text)
  const content = scalar(item.content)
  const parts: string[] = []
  if (title) parts.push(`**${title}**`)
  else if (author) parts.push(`**${author}**`)
  else if (text) parts.push(`**${text}**`)

  if (author && author !== title) parts.push(author)
  if (text && text !== title) parts.push(text)
  if (content && content !== title) parts.push(content)
  if (scalar(item.description)) parts.push(scalar(item.description)!)
  if (scalar(item.price)) parts.push(`Цена: ${scalar(item.price)}`)
  if (scalar(item.duration)) parts.push(`Длительность: ${scalar(item.duration)}`)
  if (scalar(item.date)) parts.push(`Дата: ${scalar(item.date)}`)
  if (scalar(item.rating)) parts.push(`Оценка: ${scalar(item.rating)}`)
  for (const field of ['tags', 'url', 'link'] as const) {
    if (scalar(item[field])) parts.push(`${FIELD_LABELS[field] ?? field}: ${scalar(item[field])}`)
  }
  // Даже у неполного элемента сохраняем то, что модель успела указать.
  if (!parts.length) {
    for (const [key, value] of Object.entries(item)) {
      if (key === 'title' || key === 'type') continue
      const rendered = renderValue(value)
      if (rendered) parts.push(`${FIELD_LABELS[key] ?? key}: ${rendered}`)
    }
  }
  return parts.length ? `- ${parts.join(' — ')}` : ''
}

function renderTable(headers: unknown[], rows: unknown[]): string {
  const cell = (value: unknown) => (scalar(value) ?? '').replace(/\|/g, '\\|')
  const head = headers.map(cell).join(' | ')
  const separator = headers.map(() => '---').join(' | ')
  const body = rows.map((row) => `| ${Array.isArray(row) ? row.map(cell).join(' | ') : cell(row)} |`)
  return [`| ${head} |`, `| ${separator} |`, ...body].join('\n')
}

function renderCode(code: string, lang: string): string {
  const fence = code.includes('```') ? '````' : '```'
  return `${fence}${lang}\n${code}\n${fence}`
}

function renderValue(value: unknown): string {
  const text = scalar(value)
  if (text !== undefined) return text
  if (Array.isArray(value)) return value.map((item) => scalar(item) ?? renderValue(item)).filter(Boolean).join(', ')
  if (value && typeof value === 'object') {
    return Object.entries(value as Record<string, unknown>)
      .filter(([key]) => key !== 'title' && key !== 'type')
      .map(([key, item]) => `${key}: ${renderValue(item)}`)
      .filter((line) => !line.endsWith(': '))
      .join(', ')
  }
  return ''
}

function scalar(value: unknown): string | undefined {
  if (typeof value === 'string') return value
  if (typeof value === 'number' || typeof value === 'boolean') return String(value)
  return undefined
}

function blockOf(source: string, node: Node, index: number): DslBlock {
  const start = node.position?.start.offset ?? 0
  const end = node.position?.end.offset ?? source.length
  return {
    kind: node.type === 'containerDirective' && node.name === 'header' ? 'header' : 'section',
    name: node.type === 'containerDirective' ? node.name : '',
    source: source.slice(start, end),
    start,
    end,
    index,
  }
}

function sourceOf(source: string, node: Node): string {
  const start = node.position?.start.offset
  const end = node.position?.end.offset
  return start === undefined || end === undefined ? '' : source.slice(start, end)
}

function stripFence(text: string): string {
  return text.match(/^(`{3,}|~{3,})(?:markdown|md)?[ \t]*\r?\n([\s\S]*?)\r?\n\1$/i)?.[2] ?? text
}
