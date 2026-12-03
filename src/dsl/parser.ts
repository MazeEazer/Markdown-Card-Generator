import { isMap, isScalar, parseDocument as parseYaml } from 'yaml'
import { parseAccent } from './domain/color.ts'
import { BLOCKS, type BlockName } from './schema/blocks.ts'
import { sectionSchema, type DocumentJson, type SectionJson } from './schema/document.ts'
import { frontmatterSchema } from './schema/frontmatter.ts'
import type { TableData } from '../types/card.ts'

export const UNTITLED_SECTION_TITLE = '<!-- md-card -->'
const HEADER = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/
const HEADING = /^##(?:\s+(.*))?$/
const OPEN = /^:::\s*([A-Za-z][\w-]*)\s*(.*)$/
const CLOSE = /^:::\s*$/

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
  // В ранних документах модель иногда записывала primary рядом с contacts.
  if ('primary' in header && header.contacts && typeof header.contacts === 'object' && !Array.isArray(header.contacts)) {
    if (header.contacts.primary && header.contacts.primary !== header.primary) {
      throw new Error('В шапке указаны две разные главные кнопки.')
    }
    header.contacts.primary = header.primary
    delete header.primary
  }
  if (header.accent) header.accent = parseAccent(header.accent)
  const parsed = frontmatterSchema.safeParse(header)
  if (!parsed.success) throw new Error(`Проверьте поле шапки: ${parsed.error.issues[0]?.path.join('.') || 'шапка'}.`)
  if (!parsed.data.name.trim()) throw new Error('В шапке сайта нужно указать название.')
  return { ...parsed.data, name: parsed.data.name.trim() }
}

function readTable(lines: string[]): TableData | undefined {
  const rows = lines.map((line) => line.trim()).filter(Boolean)
  const separator = (line: string) => line.includes('-') && /^[\s:|-]+$/.test(line)
  const cells = (line: string) => line.replace(/^\|/, '').replace(/\|$/, '').split('|').map((cell) => cell.trim())
  if (!rows.length) return undefined
  if (!rows.some(separator) && rows.filter((line) => /^\|.*\|$/.test(line)).length < 2) return undefined
  const headers = cells(rows[0])
  const data = rows.slice(1).filter((line) => !separator(line)).map(cells)
  if (data.some((row) => row.length > headers.length)) throw new Error('В таблице есть строки с лишними ячейками.')
  return { headers, rows: data.map((row) => headers.map((_, index) => row[index] ?? '')) }
}

function readItems(lines: string[], single: boolean): Record<string, string>[] {
  const items: Record<string, string>[] = []
  let item: Record<string, string> | undefined
  let key = ''
  for (const line of lines.map((value) => value.trim())) {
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
  let started = false

  function append(section: SectionJson) {
    document.sections.push(section)
    title = ''
  }

  function flush() {
    const table = readTable(text.filter((line) => line.includes('|')))
    if (table) {
      // В старых секциях подпись и таблица могли находиться под одним заголовком.
      const firstRow = text.findIndex((line) => line.includes('|'))
      const before = text.slice(0, firstRow).join('\n').trim()
      const after = text.slice(firstRow).filter((line) => !line.includes('|')).join('\n').trim()
      if (before) append({ type: 'text', title, content: before })
      append({ type: 'table', title, ...table })
      if (after) append({ type: 'text', title, content: after })
    } else {
      const content = text.join('\n').trim()
      if (content) append({ type: 'text', title, content })
    }
    text = []
  }

  for (let index = 0; index < lines.length; index++) {
    const line = lines[index]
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
