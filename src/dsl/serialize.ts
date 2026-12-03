// JSON проверен схемой. Записываем его сразу в MD Card.
import { stringify } from 'yaml'
import { parseAccent } from './domain/color.ts'
import { parseMarkdown, UNTITLED_SECTION_TITLE } from './parser.ts'
import { normalizeRating } from './domain/rating.ts'
import { BLOCKS } from './schema/blocks.ts'
import type { DocumentJson, SectionJson } from './schema/document.ts'
import { contactsSchema, frontmatterSchema } from './schema/frontmatter.ts'

function oneLine(value: string): string {
  return value.replace(/\s*\r?\n\s*/g, ' ').trim()
}

function frontmatter(document: DocumentJson): string {
  const header: Record<string, unknown> = {}
  for (const key of Object.keys(frontmatterSchema.shape) as (keyof DocumentJson)[]) {
    const value = key === 'accent' ? parseAccent(document.accent) : document[key]
    if (!value || ((key === 'theme' || key === 'accent') && value === 'auto')) continue
    if (key === 'contacts' && document.contacts) {
      const contacts = Object.fromEntries(Object.keys(contactsSchema.shape).flatMap((field) => {
        const value = document.contacts?.[field as keyof typeof contactsSchema.shape]
        return value ? [[field, value]] : []
      }))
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
    return [row(headers), row(headers.map(() => '---')), ...rows.map((cells) => row(headers.map((_, i) => cells[i] ?? '')))].join('\n')
  }
  if (section.type === 'code') {
    const lang = section.lang?.toLowerCase()
    return block(lang ? `code lang="${lang}"` : 'code', section.code.trim())
  }
  if (section.type === 'hours') return block('hours', section.lines.join('\n'))
  if (section.type === 'map') return section.address?.trim() ? block('map', `address: ${oneLine(section.address)}`) : ':::map\n:::'
  if (section.type === 'contacts') return ':::contacts\n:::'

  const keys = Object.keys(BLOCKS[section.type].item.shape)
  const body = section.items.map((item) => keys.flatMap((key) => {
    let value: string | undefined = (item as Record<string, string | undefined>)[key]
    if (!value) return []
    if (key === 'tags') value = value.split(/[,;]/).map((tag) => tag.trim()).filter(Boolean).join(', ')
    if (key === 'rating') value = normalizeRating(value)?.toString() ?? value
    return value?.trim() ? [`${key}: ${oneLine(value)}`] : []
  }).join('\n')).filter(Boolean).join('\n\n')
  return block(section.type, body)
}

export function serialize(document: DocumentJson): string {
  const sections = document.sections.filter((item) => item.type !== 'text' || item.content.trim()).map((item, index) => {
    const title = oneLine(item.title)
    const body = sectionBody(item)
    if (title) return `## ${title}\n${body}`
    return index === 0 ? body : `## ${UNTITLED_SECTION_TITLE}\n${body}`
  })
  return `${frontmatter(document)}\n${sections.length ? `\n${sections.join('\n\n')}\n` : ''}`
}

// Сравниваем каноническое представление полей и типы секций после повторного разбора.
export function checkRoundTrip(document: DocumentJson, markdown: string): void {
  const restored = parseMarkdown(markdown)
  const sections = document.sections.filter((section) => section.type !== 'text' || section.content.trim())
  if (serialize(restored) !== markdown || restored.sections.length !== sections.length ||
      sections.some((section, index) => {
        const actual = restored.sections[index]
        return section.type !== actual.type || oneLine(section.title) !== actual.title ||
          (section.type === 'table' && actual.type === 'table' &&
            (section.headers.length !== actual.headers.length || section.rows.length !== actual.rows.length ||
              section.rows.some((row) => row.length !== section.headers.length)))
      })) {
    throw new Error('Разметка меняет содержимое или структуру документа.')
  }
}

export function serializeChecked(document: DocumentJson): string {
  const markdown = serialize(document)
  checkRoundTrip(document, markdown)
  return markdown
}
