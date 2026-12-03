// Парсер DSL: текст → дерево разбора (AST) с позициями каждого узла.
// Правила разбора совпадают со старым src/lib/parser.ts (секции, `##` без названия, блоки `:::`),
// чтобы CardData не менялся; позиции нужны валидатору и редактору.
import type { TableData } from '../types/card.ts'
import type { BlockFieldNode, BlockItemNode, BlockNode, DocumentNode, SectionNode, SourceLine } from './ast.ts'
import { parseFrontmatter } from './frontmatter.ts'
import { parseHoursLine } from './hours.ts'
import type { Range } from './types.ts'

/** Маркер «куска» секции: `##` без названия превращается в разделитель. */
const SECTION_DIVIDER = '***'

/** Заголовок секции: `## Название`, `## ` или `##` (без названия). */
export const UNTITLED_SECTION_TITLE = '<!-- md-card -->'
const SECTION_HEADING = /^##(?:\s+(.*))?$/

export const FENCE_OPEN = /^:::\s*([A-Za-z][\w-]*)\s*(.*)$/
export const FENCE_CLOSE = /^:::\s*$/
const FIELD_LINE = /^([A-Za-z][\w-]*)\s*:\s?(.*)$/

function leadingSpaces(text: string): number {
  return text.length - text.trimStart().length
}

/** Диапазон подстроки `part`, начинающейся с индекса `index` строки, без пробелов по краям. */
function trimmedRange(line: SourceLine, index: number, part: string): Range {
  const from = line.from + index + leadingSpaces(part)
  return { from, to: from + part.trim().length }
}

/** Разбивает строки тела блока на элементы (по пустым строкам) и поля `key: value`. */
function parseItems(lines: SourceLine[], singleItem = false): BlockItemNode[] {
  const items: BlockItemNode[] = []
  let item: BlockItemNode | null = null
  let field: BlockFieldNode | null = null

  for (const line of lines) {
    const trimmed = line.text.trim()
    if (!trimmed) {
      if (!singleItem) {
        item = null
        field = null
      }
      continue
    }

    const lineRange = trimmedRange(line, 0, line.text)
    if (!item) {
      item = { from: lineRange.from, fields: [], stray: [] }
      items.push(item)
    }

    const match = trimmed.match(FIELD_LINE)
    if (match) {
      const keyFrom = lineRange.from
      const valueIndex = leadingSpaces(line.text) + trimmed.length - match[2].length
      field = {
        key: match[1].toLowerCase(),
        keyRange: { from: keyFrom, to: keyFrom + match[1].length },
        value: match[2].trim(),
        valueRange: trimmedRange(line, valueIndex, match[2]),
      }
      item.fields.push(field)
    } else if (field) {
      const wasEmpty = !field.value
      field.value = wasEmpty ? trimmed : `${field.value} ${trimmed}`
      field.valueRange = { from: wasEmpty ? lineRange.from : field.valueRange.from, to: lineRange.to }
    } else {
      item.stray.push(lineRange)
    }
  }

  return items
}

function openBlock(line: SourceLine, match: RegExpMatchArray): BlockNode {
  const from = line.from + line.text.indexOf(match[1], 3)
  return {
    name: match[1].toLowerCase(),
    nameRange: { from, to: from + match[1].length },
    attrs: match[2].trim(),
    openRange: { from: line.from, to: line.to },
    closeRange: null,
    items: [],
    lines: [],
  }
}

function closeBlock(block: BlockNode, close?: SourceLine): void {
  if (close) block.closeRange = { from: close.from, to: close.to }
  if (block.name === 'hours') {
    block.hours = block.lines.filter((line) => line.text.trim()).map((line) => ({ line, result: parseHoursLine(line.text) }))
  } else if (block.name !== 'code' && block.name !== 'contacts') {
    block.items = parseItems(block.lines, block.name === 'map')
  }
}

function isTableSeparator(line: string): boolean {
  return line.includes('-') && /^\s*\|?[\s:|-]*\|?\s*$/.test(line)
}

function parseTable(source: readonly string[]): TableData | undefined {
  const lines = source.map((line) => line.trim())
  const rowsWithCells = lines.filter((line) => line.includes('|'))
  if (!rowsWithCells.length) return undefined
  if (!lines.some(isTableSeparator) && rowsWithCells.filter((line) => /^\|.*\|$/.test(line)).length < 2) return undefined

  const cells = (line: string): string[] =>
    line
      .replace(/^\|/, '')
      .replace(/\|$/, '')
      .split('|')
      .map((cell) => cell.trim())

  const headers = cells(rowsWithCells[0])
  const rows = rowsWithCells
    .slice(1)
    .filter((line) => !isTableSeparator(line))
    .map((line) => {
      const row = cells(line)
      return headers.map((_, index) => row[index] ?? '')
    })

  return { headers, rows }
}

function parseSections(text: string, bodyFrom: number, invalidHeadings: Range[]): SectionNode[] {
  const sections: SectionNode[] = []
  let section: SectionNode | undefined
  let block: BlockNode | undefined
  let content: string[] = []
  let offset = bodyFrom

  const flush = () => {
    if (!section) return
    section.content = content.join('\n').trim()
    section.table = parseTable(content)
    sections.push(section)
    content = []
  }

  for (const raw of text.slice(bodyFrom).split('\n')) {
    const value = raw.replace(/\r$/, '')
    const line = { text: value, from: offset, to: offset + value.length }
    offset += raw.length + 1

    if (block) {
      content.push(value)
      if (FENCE_CLOSE.test(value)) {
        closeBlock(block, line)
        block = undefined
      } else {
        block.lines.push(line)
      }
      continue
    }

    const heading = value.match(SECTION_HEADING)
    if (heading) {
      const label = (heading[1] ?? '').trim()
      const untitled = label === UNTITLED_SECTION_TITLE
      const title = untitled ? '' : label
      if (title || untitled || !section) {
        flush()
        section = { from: line.from, title, content: '', blocks: [] }
      } else {
        content.push(SECTION_DIVIDER)
      }
      continue
    }
    if (/^##[^\s#]/.test(value)) {
      invalidHeadings.push({ from: line.from, to: line.from + value.trimEnd().length })
    }

    if (!section && !value.trim()) continue
    section ??= { from: line.from, title: '', content: '', blocks: [] }
    const first = /^\s+:::/.test(value) && !content.some((line) => line.trim())
    content.push(value)
    const fence = (first ? value.trimStart() : value).match(FENCE_OPEN)
    if (fence) {
      block = openBlock(line, fence)
      section.blocks.push(block)
    }
  }

  if (block) closeBlock(block)
  flush()
  return sections
}

export function parseDocument(text: string): DocumentNode {
  const frontmatter = parseFrontmatter(text)
  const invalidHeadings: Range[] = []
  return { text, frontmatter, sections: parseSections(text, frontmatter?.end ?? 0, invalidHeadings), invalidHeadings }
}
