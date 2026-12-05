import { isMap, isScalar, parseDocument as parseYaml } from 'yaml'
import { parseAccent } from '../../src/document/domain/color.ts'
import { BLOCKS, type BlockName } from '../../src/document/schema/blocks.ts'
import { sectionSchema, type DocumentJson, type SectionJson } from '../../src/document/schema/document.ts'
import { headerSchema } from '../../src/document/schema/header.ts'
import type { TableData } from './cardTypes.ts'

export const UNTITLED_SECTION_TITLE = '<!-- md-card -->'
const HEADER = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/
const HEADING = /^##(?:\s+(.*))?$/
const OPEN = /^:::\s*([A-Za-z][\w-]*)\s*(.*)$/
const CLOSE = /^:::\s*$/
const CODE_FENCE = /^ {0,3}(`{3,})([^`]*)$/
const TABLE_SEPARATOR = /^(?=[\s:|-]*-)[\s:|-]+$/
const WRAPPED_ROW = /^\|.*\|$/

function readHeader(source: string): Omit<DocumentJson, 'sections'> {
  const yaml = parseYaml(source)
  if (yaml.errors.length || !isMap(yaml.contents)) throw new Error('В шапке сайта повреждён YAML.')
  const header = yaml.toJS()
  // YAML трактует телефон без кавычек как число. Берём текст скаляра вместе со знаком.
  for (const path of [['phone'], ['contacts', 'whatsapp']]) {
    const node = yaml.getIn(path, true)
    if (isScalar(node) && typeof node.value === 'number' && node.source) {
      if (path.length === 1) header.phone = node.source
      else header.contacts.whatsapp = node.source
    }
  }
  for (const fields of [header, header.contacts]) {
    if (fields && typeof fields === 'object' && !Array.isArray(fields)) {
      for (const key of Object.keys(fields)) if (fields[key] === null) delete fields[key]
    }
  }
  // Поддерживаем сохранённые документы с primary на верхнем уровне.
  if ('primary' in header && header.contacts && typeof header.contacts === 'object' && !Array.isArray(header.contacts)) {
    if (header.contacts.primary && header.contacts.primary !== header.primary) {
      throw new Error('В шапке указаны две разные главные кнопки.')
    }
    header.contacts.primary = header.primary
    delete header.primary
  }
  if (header.accent) header.accent = parseAccent(header.accent)
  const parsed = headerSchema.safeParse(header)
  if (!parsed.success) throw new Error(`Проверьте поле шапки: ${parsed.error.issues[0]?.path.join('.') || 'шапка'}.`)
  if (!parsed.data.name.trim()) throw new Error('В шапке сайта нужно указать название.')
  return { ...parsed.data, name: parsed.data.name.trim() }
}

function tableCells(line: string): string[] {
  return line.replace(/^\|/, '').replace(/\|$/, '').split('|').map((cell) => cell.trim())
}

function readTable(lines: string[]): TableData {
  const headers = tableCells(lines[0])
  const rows: string[][] = []
  for (const line of lines.slice(1)) {
    if (TABLE_SEPARATOR.test(line)) continue
    const row = tableCells(line)
    if (row.length > headers.length) throw new Error('В таблице есть строки с лишними ячейками.')
    while (row.length < headers.length) row.push('')
    rows.push(row)
  }
  return { headers, rows }
}

function readItems(lines: string[], single: boolean): Record<string, string>[] {
  const items: Record<string, string>[] = []
  let item: Record<string, string> | undefined
  let key = ''
  for (const value of lines) {
    const line = value.trim()
    if (!line) {
      if (!single) item = undefined
      continue
    }
    const field = line.match(/^([A-Za-z][\w-]*)\s*:\s*(.*)$/)
    if (!item) {
      item = Object.create(null) as Record<string, string>
      items.push(item)
      key = ''
    }
    if (field) {
      key = field[1].toLowerCase()
      if (Object.hasOwn(item, key)) throw new Error(`Поле «${key}» повторяется в одном элементе блока.`)
      item[key] = field[2]
    } else if (key) {
      item[key] = `${item[key]} ${line}`.trim()
    } else {
      throw new Error('В блоке есть строка без названия поля.')
    }
  }
  return items
}

function readBlock(type: BlockName, title: string, attrs: string, lines: string[]): SectionJson {
  const lang = attrs.match(/^lang\s*=\s*(["']?)([\w#+-]+)\1$/i)?.[2]
  if (attrs && (type !== 'code' || !lang)) {
    throw new Error(`Не удалось прочитать параметры блока «${type}».`)
  }
  if (type === 'code') return { type, title, code: lines.join('\n').trim(), lang }
  if (type === 'hours') return { type, title, lines: lines.map((line) => line.trim()).filter(Boolean) }
  if (type === 'contacts') {
    if (lines.some((line) => line.trim())) throw new Error('В блоке контактов найдены данные вне шапки сайта.')
    return { type, title }
  }
  const items = readItems(lines, type === 'map')
  if (type === 'cards') {
    for (const item of items) {
      if (item.link && item.url && item.url !== item.link) throw new Error('У карточки указаны две разные ссылки.')
      if (item.link) item.url ||= item.link
      delete item.link
    }
  }
  if (type === 'map') {
    const address = BLOCKS.map.item.safeParse(items[0] ?? {})
    if (!address.success) throw new Error(`Проверьте данные в разделе «${title || type}».`)
    return { type, title, ...address.data }
  }
  const parsed = sectionSchema.safeParse({ type, title, items })
  if (!parsed.success) throw new Error(`Проверьте данные в разделе «${title || type}».`)
  return parsed.data
}

export function parseMarkdown(markdown: string): DocumentJson {
  const header = markdown.match(HEADER)
  if (!header) throw new Error('В Markdown отсутствует закрытая шапка сайта.')
  const document: DocumentJson = { ...readHeader(header[1]), sections: [] }
  const lines = markdown.slice(header[0].length).replace(/\r\n?/g, '\n').split('\n')
  let title = ''
  let text: string[] = []
  const codeLines = new Set<number>()
  let codeFenceLength = 0
  let started = false

  function append(section: SectionJson) {
    document.sections.push(section)
    title = ''
  }

  function flush() {
    const rows = text.map((line, index) => codeLines.has(index) ? '' : line.trim())
    let firstRow = rows.findIndex((row, index) => row.includes('|') && TABLE_SEPARATOR.test(rows[index + 1] ?? ''))
    // Таблица без разделителя распознаётся по двум строкам с внешними вертикальными чертами.
    const hasSeparator = firstRow >= 0
    if (!hasSeparator) {
      firstRow = rows.findIndex((row, index) => WRAPPED_ROW.test(row) && WRAPPED_ROW.test(rows[index + 1] ?? ''))
    }
    if (firstRow >= 0) {
      let end = firstRow + 2
      while (end < rows.length && (hasSeparator ? rows[end].includes('|') : WRAPPED_ROW.test(rows[end]))) end++
      const table = readTable(rows.slice(firstRow, end))
      // Текст вокруг таблицы становится отдельными секциями.
      const before = text.slice(0, firstRow).join('\n').trim()
      const after = text.slice(end).join('\n').trim()
      if (before) append({ type: 'text', title, content: before })
      append({ type: 'table', title, ...table })
      if (after) append({ type: 'text', title, content: after })
    } else {
      const content = text.join('\n').trim()
      if (content) append({ type: 'text', title, content })
    }
    text = []
    codeLines.clear()
  }

  for (let index = 0; index < lines.length; index++) {
    const line = lines[index]
    const codeFence = line.match(CODE_FENCE)
    if (codeFenceLength || codeFence) {
      codeLines.add(text.length)
      text.push(line)
      started = true
      if (codeFence) {
        const length = codeFence[1].length
        if (!codeFenceLength) codeFenceLength = length
        else if (length >= codeFenceLength && !codeFence[2].trim()) codeFenceLength = 0
      }
      continue
    }
    const heading = line.match(HEADING)
    if (heading) {
      const label = (heading[1] ?? '').trim()
      if (label || !started) {
        flush()
        title = label === UNTITLED_SECTION_TITLE ? '' : label
      } else {
        text.push('***')
      }
      started = true
      continue
    }
    const fence = (text.length ? line : line.trimStart()).match(OPEN)
    if (!fence) {
      if (text.length || line.trim()) text.push(line)
      if (line.trim()) started = true
      continue
    }
    const name = fence[1].toLowerCase()
    if (!Object.hasOwn(BLOCKS, name)) throw new Error(`Неизвестный блок «${name}».`)
    flush()
    const body: string[] = []
    while (++index < lines.length && !CLOSE.test(lines[index])) {
      if (name !== 'code' && (OPEN.test(lines[index]) || HEADING.test(lines[index]))) {
        throw new Error(`Блок «${name}» должен завершаться отдельной строкой :::.`)
      }
      body.push(lines[index])
    }
    if (index === lines.length) throw new Error(`Блок «${name}» не закрыт.`)
    append(readBlock(name as BlockName, title, fence[2].trim(), body))
    started = true
  }
  flush()
  return document
}
