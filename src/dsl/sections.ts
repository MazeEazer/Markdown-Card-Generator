import type { CardSection } from '../types/card.ts'
import type { BlockItemNode, SectionNode } from './ast.ts'
import { parseRating } from './rating.ts'

// В смешанной секции сохраняем исторический приоритет и первый блок выбранного типа.
const BLOCK_PRIORITY = ['code', 'accordion', 'cards', 'services', 'hours', 'reviews', 'amenities', 'map', 'contacts'] as const

function itemFields(item: BlockItemNode): Record<string, string> {
  return Object.fromEntries(item.fields.map(({ key, value }) => [key, value]))
}

export function buildSection(section: SectionNode): CardSection {
  const { title, content } = section
  const base = { title, content }
  const name = BLOCK_PRIORITY.find((type) => section.blocks.some((block) => block.name === type))
  const block = section.blocks.find((block) => block.name === name)

  if (!block) {
    return section.table ? { ...base, type: 'table', table: section.table } : { ...base, type: 'text' }
  }

  const items = block.items.map(itemFields)
  switch (name) {
    case 'code': {
      const lang = block.attrs.match(/lang\s*=\s*["']?([\w#+-]+)["']?/i)?.[1].toLowerCase() ?? ''
      const code = block.lines.map((line) => line.text).join('\n').trim()
      return { ...base, type: 'code-block', code: { lang, code } }
    }
    case 'accordion':
      return { ...base, type: 'accordion', accordion: items.map((item) => ({
        title: item.title ?? '', content: item.content ?? '',
      })).filter((item) => item.title || item.content) }
    case 'cards':
      return { ...base, type: 'card-grid', cards: items.map((item) => {
        const tags = (item.tags ?? '').split(/[,;]/).map((tag) => tag.trim()).filter(Boolean)
        return {
          title: item.title ?? '', description: item.description ?? '', icon: item.icon || undefined,
          url: (item.url || item.link || '').trim() || undefined, tags: tags.length ? tags : undefined,
        }
      }).filter((item) => item.title || item.description || item.url) }
    case 'services':
      return { ...base, type: 'services', services: items.map((item) => ({
        title: item.title ?? '', price: item.price || undefined,
        duration: item.duration || undefined, description: item.description || undefined,
      })).filter((item) => item.title || item.price || item.description) }
    case 'hours':
      return { ...base, type: 'hours', hours: block.hours?.flatMap(({ result }) => result.ok ? [result.row] : []) ?? [] }
    case 'reviews':
      return { ...base, type: 'reviews', reviews: items.map((item) => ({
        author: item.author ?? '', text: item.text ?? '', rating: parseRating(item.rating ?? '') ?? undefined,
        date: item.date || undefined,
      })).filter((item) => item.author || item.text) }
    case 'amenities':
      return { ...base, type: 'amenities', amenities: items.map((item) => ({
        key: item.key ?? '', text: item.text || undefined,
      })).filter((item) => item.key) }
    case 'map': {
      const address = items[0]?.address
      return { ...base, type: 'map', map: address ? { address } : {} }
    }
    case 'contacts':
      return { ...base, type: 'contacts' }
    default:
      return { ...base, type: 'text' }
  }
}
