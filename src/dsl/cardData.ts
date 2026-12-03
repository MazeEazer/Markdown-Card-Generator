import type { CardData, CardSection } from '../types/card.ts'
import { parseAccent } from './domain/color.ts'
import { parseHoursLine } from './domain/hours.ts'
import { parseRating } from './domain/rating.ts'
import type { DocumentJson, SectionJson } from './schema/document.ts'

function cardSection(section: SectionJson): CardSection {
  const base = { title: section.title, content: '', type: section.type }
  switch (section.type) {
    case 'text': return { ...base, type: 'text', content: section.content }
    case 'table': return { ...base, type: 'table', table: { headers: section.headers, rows: section.rows } }
    case 'code': return { ...base, type: 'code-block', code: { lang: section.lang?.toLowerCase() ?? '', code: section.code } }
    case 'cards': return { ...base, type: 'card-grid', cards: section.items.map(({ tags, ...item }) => ({
      ...item, description: item.description ?? '', tags: tags?.split(/[,;]/).map((tag) => tag.trim()).filter(Boolean),
    })) }
    case 'accordion': return { ...base, type: 'accordion', accordion: section.items }
    case 'services': return { ...base, type: 'services', services: section.items }
    case 'amenities': return { ...base, type: 'amenities', amenities: section.items }
    case 'reviews': return { ...base, type: 'reviews', reviews: section.items.map((item) => ({
      ...item, author: item.author ?? '', rating: parseRating(item.rating ?? '') ?? undefined,
    })) }
    case 'hours': return { ...base, type: 'hours', hours: section.lines.flatMap((line) => {
      const result = parseHoursLine(line)
      return result.ok ? [result.row] : []
    }) }
    case 'map': return { ...base, type: 'map', map: { address: section.address } }
    case 'contacts': return { ...base, type: 'contacts' }
  }
}

export function toCardData(document: DocumentJson): CardData {
  return {
    ...document, title: document.title ?? '', theme: document.theme ?? 'auto',
    accent: parseAccent(document.accent), links: document.links ?? [],
    sections: document.sections.map(cardSection),
  }
}

export const FALLBACK_CARD: CardData = {
  name: 'Без имени',
  title: '',
  theme: 'auto',
  accent: 'auto',
  links: [],
  sections: [],
}
