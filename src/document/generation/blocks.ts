/** Точечный ремонт DSL между полными попытками генерации. Исправные секции остаются в исходном тексте. */

import { isSectionNode, markdown, sectionFields, type SectionNode } from '../dsl.ts'
import { sectionSchema } from '../schema/document.ts'
import { hasMissingPrimary, validateSection, type Diagnostic } from '../validate.ts'
import { decodeModelDsl, responseIssue, schemaDiagnostics, unwrapModelDsl } from './decode.ts'

interface DslBlock {
  node: SectionNode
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
function splitDsl(source: string, includeStrayClosers = false): (DslBlock | null)[] {
  const nodes = markdown.parse(source).children
  const blocks: (DslBlock | null)[] = []
  for (let index = 0; index < nodes.length; index++) {
    const node = nodes[index]
    if (!(node.type === 'containerDirective' && node.name === 'header') && !isSectionNode(node)) {
      blocks.push(null)
      continue
    }
    const start = node.position!.start.offset!
    let end = node.position!.end.offset!
    // Лишняя закрывающая строка из двоеточий после секции тоже относится к её ремонту.
    while (includeStrayClosers && node.name !== 'header') {
      const next = nodes[index + 1]
      if (next?.type !== 'paragraph') break
      const nextEnd = next.position!.end.offset!
      if (!/^:{2,}$/.test(source.slice(next.position!.start.offset!, nextEnd).trim())) break
      index++
      end = nextEnd
    }
    blocks.push({ node, name: node.name, source: source.slice(start, end), start, end })
  }
  return blocks
}

/**
 * Возвращает шапку и список ошибочных секций для ремонта. Если шапка повреждена, границы
 * неоднозначны или ошибок секций нет, возвращает null.
 */
export function inspectDsl(source: string): { header: DslBlock; invalid: BlockIssue[] } | null {
  const [header, ...sections] = splitDsl(source, true)
  if (header?.name !== 'header') return null
  const decoded = decodeModelDsl(header.source)
  if (!decoded.ok || hasMissingPrimary(decoded.document) ||
      sections.some((block) => !block || block.name === 'header')) return null
  const invalid = sections.flatMap((block, index) => {
    const issues = blockIssues(source, block!, index)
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
    'Верни по одной секции на блок в исходном порядке. У ::card, ::review, ::question, ::map и ::contacts нет закрывающей строки. ' +
    'После последней секции закончи документ без общей ограды. Сохрани публичные факты, назначения контактов и связи проектов с фото. ' +
    'Опусти закрытые и неподтверждённые сведения. Если факты не помещаются в исходный тип, верни одну секцию :::text с обычным Markdown.',
  )
  return lines.join('\n\n')
}

/**
 * Проверяет ответ на точечный запрос и возвращает блоки для подстановки либо null. Каждая замена
 * должна подойти к своей позиции и пройти разбор и схему секции.
 */
export function parseBlockRepairs(output: string, expected: readonly BlockIssue[], header: DslBlock): DslBlock[] | null {
  const source = unwrapModelDsl(output)
  const blocks = splitDsl(source)
  // Иногда модель повторяет предоставленную шапку. Принимаем только точную копию.
  if (blocks[0]?.source === header.source) blocks.shift()
  if (blocks.length !== expected.length) return null
  const result: DslBlock[] = []
  for (const [index, block] of blocks.entries()) {
    const original = expected[index].block
    if (!block || (block.name !== original.name && block.name !== 'text')) return null
    if (blockIssues(source, block).length) return null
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
 * Проверяет уже разобранный узел секции и возвращает ошибки синтаксиса, схемы или содержимого.
 * Исходный индекс нужен для сообщения о разделе.
 */
function blockIssues(source: string, block: DslBlock, index?: number): Diagnostic[] {
  try {
    if (block.end > block.node.position!.end.offset!) throw new Error('Уберите лишнюю закрывающую строку после секции.')
    const checked = sectionSchema.safeParse(sectionFields(source, block.node))
    if (!checked.success) return schemaDiagnostics(checked.error.issues, 'dsl-schema')
    return index === undefined ? [] : validateSection(checked.data, index).filter(({ severity }) => severity === 'error')
  } catch (error) {
    return [responseIssue('dsl-syntax', (error as Error).message)]
  }
}
