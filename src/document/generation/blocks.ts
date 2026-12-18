/** Точечный ремонт DSL между полными попытками генерации. Исправные секции остаются в исходном тексте. */

import { markdown, sectionFields } from '../dsl.ts'
import { sectionSchema } from '../schema/document.ts'
import { hasMissingPrimary, validateSection, type Diagnostic } from '../validate.ts'
import { decodeModelDsl, responseIssue, schemaDiagnostics, unwrapModelDsl } from './decode.ts'

interface DslBlock {
  node: Parameters<typeof sectionFields>[1]
  name: string
  source: string
  start: number
  end: number
}

interface BlockIssue {
  block: DslBlock
  issues: Diagnostic[]
}

interface BlockRepairPlan {
  header: DslBlock
  invalid: BlockIssue[]
}

// Посторонний узел (null) делает границы ремонта ненадёжными.
function splitDsl(source: string, includeStrayClosers = false): (DslBlock | null)[] {
  const nodes = markdown.parse(source).children
  const blocks: (DslBlock | null)[] = []
  for (let index = 0; index < nodes.length; index++) {
    const node = nodes[index]
    if (node.type !== 'containerDirective') {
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

export function inspectDsl(source: string): BlockRepairPlan | null {
  const [header, ...sections] = splitDsl(source, true)
  if (header?.name !== 'header') return null
  const decoded = decodeModelDsl(header.source)
  if (!decoded.ok || hasMissingPrimary(decoded.document) ||
      !sections.every((block) => block !== null) || sections.some((block) => block.name === 'header')) return null
  const invalid: BlockIssue[] = []
  for (const [index, block] of sections.entries()) {
    const issues = blockIssues(source, block, index)
    if (issues.length) invalid.push({ block, issues })
  }
  return invalid.length ? { header, invalid } : null
}

export function buildBlockRepairRequest(description: string, { header, invalid }: BlockRepairPlan): string {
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
    'Верни по одной секции на блок в исходном порядке. Закрой каждую секцию строкой :::. У ::card, ::review и ::question нет своей закрывающей строки. ' +
    'После последней секции закончи документ без общей ограды. Сохрани публичные факты, назначения контактов и связи проектов с фото. ' +
    'Опусти закрытые и неподтверждённые сведения. Если факты не помещаются в исходный тип, верни одну секцию :::text с обычным Markdown.',
  )
  return lines.join('\n\n')
}

export function applyBlockRepair(source: string, { header, invalid }: BlockRepairPlan, output: string) {
  const repair = unwrapModelDsl(output)
  const replacements = splitDsl(repair)
  // Иногда модель повторяет предоставленную шапку. Принимаем только точную копию.
  if (replacements[0]?.source === header.source) replacements.shift()
  if (replacements.length !== invalid.length || !replacements.every((block) => block !== null)) return null

  let downgraded = false
  for (const [index, replacement] of replacements.entries()) {
    const original = invalid[index].block
    if (replacement.name !== original.name && replacement.name !== 'text') return null
    if (blockIssues(repair, replacement).length) return null
    if (replacement.name !== original.name) downgraded = true
  }

  // Подставляем справа налево, чтобы смещения соседних блоков оставались исходными.
  let end = source.length
  let result = ''
  for (let index = invalid.length - 1; index >= 0; index--) {
    const block = invalid[index].block
    if (block.end > end || source.slice(block.start, block.end) !== block.source) return null
    result = replacements[index].source + source.slice(block.end, end) + result
    end = block.start
  }
  return { source: source.slice(0, end) + result, downgraded }
}

// При инспекции индекс нужен для диагностики содержимого. После подстановки
// содержимое проверяется в контексте всего документа.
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
