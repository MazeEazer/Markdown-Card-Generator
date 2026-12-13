import { markdown, readDsl, serializeSection } from '../dsl.ts'
import { amenityDisplay } from '../schema/amenities.ts'
import { BLOCKS } from '../schema/blocks.ts'
import { sectionSchema } from '../schema/document.ts'
import { validateSection, type Diagnostic } from '../validate.ts'
import { decodeModelDsl, unwrapModelDsl } from './decode.ts'
import { responseIssue, schemaDiagnostics } from './diagnostics.ts'
import { recoveryNumbersGrounded } from './groundFacts.ts'
import { coerceTextScalars, yamlValue } from './normalize.ts'

const SYNTHETIC_HEADER = ':::header\nname: Проверка\n:::'

interface DslBlock {
  name: string
  source: string
  start: number
  end: number
}

interface BlockIssue {
  block: DslBlock
  issues: Diagnostic[]
}

function splitDsl(source: string): (DslBlock | null)[] {
  return markdown.parse(source).children.map((node) => {
    if (node.type !== 'containerDirective') return null
    const start = node.position!.start.offset!
    const end = node.position!.end.offset!
    return { name: node.name, source: source.slice(start, end), start, end }
  })
}

/** Точечная замена возможна при корректной шапке и однозначных границах секций. */
export function inspectDsl(source: string): { header: DslBlock; invalid: BlockIssue[] } | null {
  const [header, ...sections] = splitDsl(source)
  if (header?.name !== 'header' || !decodeModelDsl(header.source, '').ok ||
      sections.some((block) => !block || block.name === 'header')) return null
  const invalid = sections.flatMap((block, index) => {
    const issues = blockIssues(block!, index)
    return issues.length ? [{ block: block!, issues }] : []
  })
  return invalid.length ? { header, invalid } : null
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

/** Принимаем ровно запрошенные секции в исходном порядке. */
export function parseBlockRepairs(output: string, expected: readonly BlockIssue[], header: DslBlock, description: string): DslBlock[] | null {
  const blocks = splitDsl(unwrapModelDsl(output))
  // Иногда модель повторяет предоставленную шапку. Принимаем только точную копию.
  if (blocks[0]?.source === header.source) blocks.shift()
  if (blocks.length !== expected.length) return null
  const result: DslBlock[] = []
  for (const [index, block] of blocks.entries()) {
    const original = expected[index].block
    if (!block || (block.name !== original.name && block.name !== 'text') ||
        !preservesBlockFacts(original.source, block.source) ||
        (block.name === 'text' && !recoveryNumbersGrounded(description, block.source))) return null
    const parsed = readDsl(`${SYNTHETIC_HEADER}\n\n${block.source}`)
    if (parsed.errors.length || !sectionSchema.safeParse(parsed.raw.sections[0]).success) return null
    result.push(block)
  }
  return result
}

function preservesBlockFacts(original: string, replacement: string): boolean {
  const compact = replacement.replace(/[\s\-–—()]/g, '')
  const lower = replacement.toLowerCase()
  const links = /https?:\/\/[^\s)\]>"']+|[\w.+-]+@[\w.-]+\.\w+|(?<![\w/])@[a-z0-9_]{3,}/gi
  return (original.match(/\d{2,}/g) ?? []).every((value) => compact.includes(value)) &&
    (original.match(links) ?? []).every((value) => lower.includes(value.toLowerCase()))
}

export function mergeBlockRepairs(
  source: string,
  invalid: readonly BlockIssue[],
  replacements: readonly string[],
): string | null {
  if (invalid.length !== replacements.length) return null
  let end = source.length
  let result = ''
  for (let index = invalid.length - 1; index >= 0; index--) {
    const block = invalid[index].block
    if (block.end > end || source.slice(block.start, block.end) !== block.source) return null
    result = replacements[index] + source.slice(block.end, end) + result
    end = block.start
  }
  return source.slice(0, end) + result
}

export function downgradeInvalidSections(source: string, invalid: readonly BlockIssue[], description: string) {
  const replacements = invalid.map(({ block }) => blockToText(block, description))
  if (!replacements.some(Boolean)) return null
  const merged = mergeBlockRepairs(source, invalid, replacements.map((text) => text ?? ''))
  return merged === null ? null : { source: merged, complete: replacements.every(Boolean) }
}

function blockIssues(block: DslBlock, index: number): Diagnostic[] {
  const parsed = readDsl(`${SYNTHETIC_HEADER}\n\n${block.source}`)
  if (parsed.errors.length) return parsed.errors.map((message) => responseIssue('dsl-syntax', message))
  const checked = sectionSchema.safeParse(coerceTextScalars(parsed.raw.sections[0]).value)
  if (!checked.success) return schemaDiagnostics(checked.error.issues, 'dsl-schema')
  return validateSection(checked.data, index).filter(({ severity }) => severity === 'error')
}

const FIELD_LABELS: Record<string, string> = {
  description: 'Описание', price: 'Цена', duration: 'Длительность',
  author: 'Автор', date: 'Дата', rating: 'Оценка', tags: 'Метки',
}

function blockToText(block: DslBlock, description: string): string | null {
  const lines = block.source.split(/\r?\n/)
  const opening = lines.shift() ?? ''
  if (/^:{3,}[ \t]*$/.test(lines.at(-1) ?? '')) lines.pop()
  const data = yamlValue(lines.join('\n'))
  // Резервный текст строится из известных полей. Сырой YAML не показываем.
  if (!data || typeof data !== 'object') return null
  const fields = Array.isArray(data) ? { items: data } : data as Record<string, unknown>
  const title = scalar(fields.title) || /\[([^\]]*)\]/.exec(opening)?.[1] ||
    BLOCKS[block.name as keyof typeof BLOCKS]?.label || 'Дополнительно'
  let content = ''
  if (Array.isArray(fields.headers) && Array.isArray(fields.rows)) {
    const row = (cells: unknown[]) => `| ${cells.map((cell) => scalar(cell).replace(/\|/g, '\\|')).join(' | ')} |`
    const rows = fields.rows.filter((cells) => recoveryNumbersGrounded(description, row(Array.isArray(cells) ? cells : [cells])))
    if (rows.length) content = [
      row(fields.headers), row(fields.headers.map(() => '---')),
      ...rows.map((cells) => row(Array.isArray(cells) ? cells : [cells])),
    ].join('\n')
  } else if (Array.isArray(fields.items)) {
    content = fields.items.map(itemText).filter((line) => line && recoveryNumbersGrounded(description, line))
      .map((line) => `- ${line}`).join('\n')
  } else if (Array.isArray(fields.lines)) {
    // Расписание в свободном тексте сохраняем только при дословном подтверждении.
    content = fields.lines.map(scalar).filter((line) => line && description.includes(line)).map((line) => `- ${line}`).join('\n')
  } else if (typeof fields.code === 'string') {
    if (!description.includes(fields.code)) return null
    const fence = '~'.repeat(Math.max(3, ...[...fields.code.matchAll(/^ {0,3}(~{3,})/gm)].map((match) => match[1].length + 1)))
    content = `${fence}\n${fields.code}\n${fence}`
  } else {
    content = scalar(fields.content ?? fields.text ?? fields.description)
  }
  if (!content.trim() || !recoveryNumbersGrounded(description, content + '\n' + title)) return null
  return serializeSection({ type: 'text', title, content })
}

function itemText(value: unknown): string {
  if (typeof value === 'string') return value
  if (!value || typeof value !== 'object' || Array.isArray(value)) return ''
  const item = value as Record<string, unknown>
  const key = scalar(item.key)
  if (key) {
    const { label, note } = amenityDisplay({ key, text: scalar(item.text) || undefined })
    return note ? `${label} — ${note}` : label
  }
  return [scalar(item.title), scalar(item.text), scalar(item.content), scalar(item.url ?? item.link),
    ...Object.entries(FIELD_LABELS).flatMap(([field, label]) => {
      const text = scalar(item[field])
      return text ? [`${label}: ${text}`] : []
    }),
  ].filter(Boolean).join(' — ')
}

function scalar(value: unknown): string {
  return typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean' ? String(value) : ''
}
