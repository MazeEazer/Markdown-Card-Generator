/** Точечный ремонт DSL между полными попытками генерации. Исправные секции остаются в исходном тексте. */

import { markdown, readDsl } from '../dsl.ts'
import { sectionSchema } from '../schema/document.ts'
import { validateSection, type Diagnostic } from '../validate.ts'
import { decodeModelDsl, responseIssue, schemaDiagnostics, unwrapModelDsl } from './decode.ts'

const SYNTHETIC_HEADER = ':::header\n# Проверка\n:::'

interface DslBlock {
  name: string
  source: string
  start: number
  end: number
}

export interface BlockIssue {
  block: DslBlock
  issues: Diagnostic[]
}

/**
 * Выделяет верхнеуровневые директивы вместе со смещениями. Значение null отмечает посторонний
 * узел Markdown, из-за которого границы ремонта нельзя считать надёжными.
 */
function splitDsl(source: string): (DslBlock | null)[] {
  return markdown.parse(source).children.map((node) => {
    if (node.type !== 'containerDirective') return null
    const start = node.position!.start.offset!
    const end = node.position!.end.offset!
    return { name: node.name, source: source.slice(start, end), start, end }
  })
}

/**
 * Возвращает шапку и список ошибочных секций для ремонта. Если шапка повреждена, границы
 * неоднозначны или ошибок секций нет, возвращает null.
 */
export function inspectDsl(source: string): { header: DslBlock; invalid: BlockIssue[] } | null {
  const nodes = markdown.parse(source).children
  const blocks: (DslBlock | null)[] = []
  for (let index = 0; index < nodes.length; index++) {
    const node = nodes[index]
    if (node.type !== 'containerDirective') { blocks.push(null); continue }
    const start = node.position!.start.offset!
    let end = node.position!.end.offset!
    // Лишняя закрывающая строка из двоеточий после секции тоже относится к её ремонту.
    if (node.name !== 'header') while (true) {
      const next = nodes[index + 1]
      if (next?.type !== 'paragraph') break
      const nextEnd = next.position!.end.offset!
      if (!/^:{2,}$/.test(source.slice(next.position!.start.offset!, nextEnd).trim())) break
      index++
      end = nextEnd
    }
    blocks.push({ name: node.name, source: source.slice(start, end), start, end })
  }
  const [header, ...sections] = blocks
  if (header?.name !== 'header' || !decodeModelDsl(header.source).ok ||
      sections.some((block) => !block || block.name === 'header')) return null
  const invalid = sections.flatMap((block, index) => {
    const issues = blockIssues(block!, index)
    return issues.length ? [{ block: block!, issues }] : []
  })
  return invalid.length ? { header, invalid } : null
}

/**
 * Собирает запрос из описания бизнеса, шапки и ошибочных блоков с их диагностикой. Шапка нужна
 * модели как контекст, а порядок блоков задаёт порядок замен.
 */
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
    'Верни по одной секции на каждый указанный блок в том же порядке. Закрой только открытые директивы, без общей ограды. ' +
    'В секции reviews у ::review нет закрывающей строки: ::: ставь один раз после последнего отзыва, не вставляй ::: между отзывами; лишняя вторая ::: после последнего отзыва — ошибка. ' +
    'В cards и accordion внешняя ограда — четыре двоеточия (::::), каждый элемент — три (:::); закрывай внешний блок строкой ::::. ' +
    'Сохрани все публичные факты и связи между ними. Новых сведений не добавляй. Закрытые значения не упоминай даже в пояснениях. Используй синтаксис Markdown DSL из системного промпта, без YAML и JSON. ' +
    'Если в теле contacts есть публичный текст, замени весь блок одним :::text[Заголовок]. Сохрани назначение каждого канала и условия. Не возвращай отдельный contacts: реквизиты остаются в шапке. ' +
    'Для остальных блоков сохрани исходный тип, если он позволяет передать все факты. Иначе верни один :::text[Заголовок] с обычным Markdown, без YAML и сырых полей.',
  )
  return lines.join('\n\n')
}

/**
 * Проверяет ответ на точечный запрос и возвращает блоки для подстановки либо null. Каждая замена
 * должна подойти к своей позиции и пройти разбор и схему секции.
 */
export function parseBlockRepairs(output: string, expected: readonly BlockIssue[], header: DslBlock): DslBlock[] | null {
  const blocks = splitDsl(unwrapModelDsl(output))
  // Иногда модель повторяет предоставленную шапку. Принимаем только точную копию.
  if (blocks[0]?.source === header.source) blocks.shift()
  if (blocks.length !== expected.length) return null
  const result: DslBlock[] = []
  for (const [index, block] of blocks.entries()) {
    const original = expected[index].block
    if (!block || (block.name !== original.name && block.name !== 'text')) return null
    const parsed = readDsl(`${SYNTHETIC_HEADER}\n\n${block.source}`)
    if (parsed.errors.length || !sectionSchema.safeParse(parsed.raw.sections[0]).success) return null
    result.push(block)
  }
  return result
}

/**
 * Собирает DSL с заменами справа налево по исходным смещениям. При несовпадении текста или
 * пересечении диапазонов возвращает null, чтобы сохранить соседние блоки.
 */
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

/**
 * Разбирает один блок с технической шапкой и возвращает ошибки синтаксиса, схемы или содержимого.
 * Исходный индекс нужен для сообщения о разделе.
 */
function blockIssues(block: DslBlock, index: number): Diagnostic[] {
  const parsed = readDsl(`${SYNTHETIC_HEADER}\n\n${block.source}`)
  if (parsed.errors.length) return parsed.errors.map((message) => responseIssue('dsl-syntax', message))
  const checked = sectionSchema.safeParse(parsed.raw.sections[0])
  if (!checked.success) return schemaDiagnostics(checked.error.issues, 'dsl-schema')
  return validateSection(checked.data, index).filter(({ severity }) => severity === 'error')
}
