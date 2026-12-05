import { stringify } from 'yaml'
import { parseAccent } from '../../src/document/domain/color.ts'
import { parseMarkdown, UNTITLED_SECTION_TITLE } from './parser.ts'
import { normalizeRating } from '../../src/document/domain/rating.ts'
import { BLOCKS } from '../../src/document/schema/blocks.ts'
import type { DocumentJson, SectionJson } from '../../src/document/schema/document.ts'
import { contactsSchema, headerSchema } from '../../src/document/schema/header.ts'

function oneLine(value: string): string {
  return value.replace(/\s*\r?\n\s*/g, ' ').trim()
}

function frontmatter(document: DocumentJson): string {
  const header: Record<string, unknown> = {}
  for (const key of Object.keys(headerSchema.shape) as (keyof DocumentJson)[]) {
    const value = key === 'accent' ? parseAccent(document.accent) : document[key]
    if (!value || ((key === 'theme' || key === 'accent') && value === 'auto')) continue
    if (key === 'contacts' && document.contacts) {
      const contacts: Record<string, string> = {}
      for (const field of Object.keys(contactsSchema.shape) as (keyof typeof contactsSchema.shape)[]) {
        const value = document.contacts[field]
        if (value) contacts[field] = value
      }
      if (Object.keys(contacts).length) header.contacts = contacts
    } else if (key !== 'links' || document.links?.length) {
      header[key] = key === 'name' ? document.name.trim() : value
    }
  }
  return `---\n${stringify(header, { lineWidth: 0 })}---`
}

function block(name: string, body: string): string {
  return `:::${name}\n${body}\n:::`
}

function sectionBody(section: SectionJson): string {
  if (section.type === 'text') return section.content.trim()
  if (section.type === 'table') {
    const row = (cells: string[]) => `| ${cells.map(oneLine).join(' | ')} |`
    const { headers, rows } = section
    const lines = [row(headers), row(headers.map(() => '---'))]
    for (const cells of rows) {
      const filled = headers.map((_, index) => cells[index] ?? '')
      lines.push(row(filled))
    }
    return lines.join('\n')
  }
  if (section.type === 'code') {
    const lang = section.lang?.toLowerCase()
    return block(lang ? `code lang="${lang}"` : 'code', section.code.trim())
  }
  if (section.type === 'hours') return block('hours', section.lines.join('\n'))
  if (section.type === 'map') return section.address?.trim() ? block('map', `address: ${oneLine(section.address)}`) : ':::map\n:::'
  if (section.type === 'contacts') return ':::contacts\n:::'

  const keys = Object.keys(BLOCKS[section.type].item.shape)
  const items: string[] = []
  for (const item of section.items) {
    const lines: string[] = []
    for (const key of keys) {
      const field: unknown = Reflect.get(item, key)
      if (typeof field !== 'string' || !field) continue
      let value = field
      if (key === 'tags') value = value.split(/[,;]/).map((tag) => tag.trim()).filter(Boolean).join(', ')
      else if (key === 'rating') value = normalizeRating(value)?.toString() ?? value
      if (value.trim()) lines.push(`${key}: ${oneLine(value)}`)
    }
    if (lines.length) items.push(lines.join('\n'))
  }
  return block(section.type, items.join('\n\n'))
}

export function serialize(document: DocumentJson): string {
  const sections: string[] = []
  for (const section of document.sections) {
    if (section.type === 'text' && !section.content.trim()) continue
    const title = oneLine(section.title)
    const body = sectionBody(section)
    if (title) sections.push(`## ${title}\n${body}`)
    else if (sections.length) sections.push(`## ${UNTITLED_SECTION_TITLE}\n${body}`)
    else sections.push(body)
  }
  const header = frontmatter(document)
  if (!sections.length) return header + '\n'
  return `${header}\n\n${sections.join('\n\n')}\n`
}

// Сверяем канонический Markdown и форму секций. Таблицы дополнительно сверяем по размерам.
export function checkRoundTrip(document: DocumentJson, markdown: string): void {
  const restored = parseMarkdown(markdown)
  const sections = document.sections.filter((section) => section.type !== 'text' || section.content.trim())
  const message = 'Разметка меняет содержимое или структуру документа.'
  if (serialize(restored) !== markdown || restored.sections.length !== sections.length) {
    throw new Error(message)
  }
  for (const [index, section] of sections.entries()) {
    const actual = restored.sections[index]
    if (section.type !== actual.type || oneLine(section.title) !== actual.title) throw new Error(message)
    if (section.type !== 'table' || actual.type !== 'table') continue
    const width = section.headers.length
    if (width !== actual.headers.length || section.rows.length !== actual.rows.length) throw new Error(message)
    if (section.rows.some((row) => row.length !== width)) throw new Error(message)
  }
}

export function serializeChecked(document: DocumentJson): string {
  const markdown = serialize(document)
  checkRoundTrip(document, markdown)
  return markdown
}
