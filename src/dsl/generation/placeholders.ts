import type { DocumentJson } from '../schema/document.ts'
import { letters } from './words.ts'

const LEGACY_MARKER = /(?:^|\s|[—–-])из описания[.!]?$/iu

export function cleanPlaceholderValue(value: string, description: string, fixed: string[]): string | undefined {
  if (/^[\s—–\-.]*$/.test(value)) {
    fixed.push('empty-field')
    return
  }
  if (!LEGACY_MARKER.test(value.trim())) return value
  const rest = value.trim().replace(/(?:\s*[—–-])?\s*из описания[.!]?$/iu, '').trim()
  if (rest && letters(description).includes(letters(rest))) {
    fixed.push('placeholder-stripped')
    return rest
  }
  fixed.push('placeholder-value')
}

export function removePlaceholders(document: DocumentJson, description: string, fixed: string[]): void {
  const clean = (object: object, skip: string[] = []) => {
    const fields = object as Record<string, unknown>
    for (const [key, value] of Object.entries(fields)) {
      if (typeof value !== 'string' || skip.includes(key)) continue
      const result = cleanPlaceholderValue(value, description, fixed)
      if (result === undefined) delete fields[key]
      else fields[key] = result
    }
  }

  clean(document, ['name'])
  if (document.contacts) clean(document.contacts)
  document.links = document.links?.filter((link) => {
    clean(link)
    return link.label && link.url
  })
  for (const section of document.sections) {
    if (section.type === 'text') {
      section.content = section.content.split('\n').map((line) =>
        LEGACY_MARKER.test(line.trim()) ? cleanPlaceholderValue(line, description, fixed) ?? '' : line,
      ).join('\n').trim()
    }
    if (section.type === 'map') clean(section, ['type', 'title'])
    if ('items' in section) {
      for (const item of section.items) clean(item)
      if (section.type === 'reviews') section.items = section.items.filter((item) => item.text)
      else if (section.type === 'accordion') section.items = section.items.filter((item) => item.title && item.content)
      else if (section.type !== 'amenities') section.items = section.items.filter((item) => item.title)
    }
  }
}
