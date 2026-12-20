import { contactLinks } from '../document/domain/contactLinks.ts'
import { mapLinks, mapQuery } from '../document/domain/mapLinks.ts'
import { formatPrice } from '../document/domain/price.ts'
import { amenityDisplay } from '../document/schema/amenities.ts'
import type { DocumentJson, SectionJson } from '../document/schema/document.ts'

const literal = (text: string) => text.replace(/\s*\r?\n\s*/g, ' ').replace(/[\\`*_{}[\]<>#!|~&]/g, '\\$&')
const link = (label: string, url?: string | null) =>
  url && /^(https?:|tel:|mailto:)/i.test(url)
    ? `[${literal(label)}](<${url.replace(/[\s<>\\]/g, encodeURIComponent)}>)`
    : literal(label)
const list = (items: string[]) => items.filter(Boolean).map((text) => '- ' + text).join('\n')

export function fencedCode(code: string, lang = ''): string {
  let size = 3
  for (const [run] of code.matchAll(/`+/g)) size = Math.max(size, run.length + 1)
  const fence = '`'.repeat(size)
  return `${fence}${/^[\w#+-]+$/.test(lang) ? lang : ''}\n${code}\n${fence}`
}

function sectionMarkdown(section: SectionJson, document: DocumentJson): string {
  switch (section.type) {
    case 'text': return section.content
    case 'code': return fencedCode(section.code, section.lang)
    case 'table': {
      const row = (cells: string[]) => '| ' + cells.join(' | ') + ' |'
      return [row(section.headers.map(literal)), row(section.headers.map(() => '---')),
        ...section.rows.map((cells) => row(section.headers.map((_, i) => literal(cells[i] ?? ''))))].join('\n')
    }
    case 'accordion': return section.items.map(({ title, content }) => `### ${literal(title)}\n\n${content}`).join('\n\n')
    case 'cards': return list(section.items.map(({ title, url, description, tags }) =>
      [link(title, url), description && literal(description), tags && literal(tags)].filter(Boolean).join(' · ')))
    case 'services': return list(section.items.map(({ title, price, duration, description }) =>
      [literal(title), price && literal(formatPrice(price, document.currency)), duration && literal(duration),
        description && literal(description)].filter(Boolean).join(' · ')))
    case 'hours': return list(section.lines.map(literal))
    case 'reviews': return section.items.map(({ text, author, rating, date }) =>
      `> ${literal(text)}` + ([author, rating && `${rating}/5`, date].some(Boolean)
        ? '\n>\n> ' + [author, rating && `${rating}/5`, date].filter(Boolean).map((value) => literal(value!)).join(' · ') : '')).join('\n\n')
    case 'amenities': return list(section.items.map((item) => {
      const { label, note } = amenityDisplay(item)
      return literal(label + (note ? ` — ${note}` : ''))
    }))
    case 'contacts': return [literal([document.city, document.address].filter(Boolean).join(', ')),
      list(contactLinks(document).map(({ display, href }) => link(display, href)))].filter(Boolean).join('\n\n')
    case 'map': {
      const address = mapQuery(document, section.address)
      return address ? [literal(address), link('Яндекс Карты', mapLinks(address).yandex), link('2ГИС', mapLinks(address).twoGis)].join('\n\n') : ''
    }
  }
}

export function documentToMarkdown(document: DocumentJson): string {
  return [
    '# ' + literal(document.name), document.title && literal(document.title),
    document.location && literal(document.location),
    document.avatar && /^(https?:)/i.test(document.avatar) && '!' + link(document.name, document.avatar),
    list((document.links ?? []).map(({ label, url }) => link(label, url))),
    ...document.sections.map((section) => [section.title && '## ' + literal(section.title), sectionMarkdown(section, document)]
      .filter(Boolean).join('\n\n')),
  ].filter(Boolean).join('\n\n') + '\n'
}

export function exportFilename(name: string, extension: 'html' | 'md'): string {
  const slug = name.normalize('NFC').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '-')
    .replace(/^-|-$/g, '').slice(0, 60).replace(/-$/, '')
  return `card-${slug || 'сайт'}.${extension}`
}
