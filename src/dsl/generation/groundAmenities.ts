import { AMENITIES } from '../schema/amenities.ts'
import type { DocumentJson } from '../schema/document.ts'
import { letters } from './words.ts'

export const UNGROUNDED_AMENITY = 'ungrounded-amenity'
export const UNGROUNDED_AMENITY_TEXT = 'ungrounded-amenity-text'

const NEGATED = /(?:^|\s)(?:нет|без|не|нельзя|запрещен\S*)(?=\s|$)/u
const COFFEE_LIST = /(?<=^\s*(?:есть|нет|без)\s+)бесплатн\p{L}*\s+wi[\s-]?fi,\s*кофе(?:\s+и\s+парковк\p{L}*)?\s*$/u

export function groundAmenities(document: DocumentJson, description: string, fixed: string[]): void {
  // В этом перечне «есть» или «нет» относится ко всем удобствам по обе стороны запятой.
  const clauses = letters(description).split(/[.!?;\n]|\s+(?:но|зато|а)\s+/u)
    .flatMap((clause) => COFFEE_LIST.test(clause) ? [clause] : clause.split(','))
  for (const section of document.sections) {
    if (section.type !== 'amenities') continue
    section.items = section.items.filter((item) => {
      const mentions = clauses.filter((clause) => {
        const match = AMENITIES[item.key].mention.exec(clause) ?? (item.key === 'coffee' ? COFFEE_LIST.exec(clause) : null)
        if (!match) return false
        const rest = clause.slice(0, match.index) + ' ' + clause.slice(match.index + match[0].length)
        return !NEGATED.test(rest) && !/(?:^|\s)не\s/u.test(match[0])
          && !(item.key === 'card' && /только\s+наличн/u.test(clause))
      })
      if (!mentions.length) {
        fixed.push(UNGROUNDED_AMENITY)
        return false
      }
      const text = item.text && letters(item.text.trim())
      if (text && !mentions.some((clause) => clause.includes(text))) {
        delete item.text
        fixed.push(UNGROUNDED_AMENITY_TEXT)
      }
      return true
    })
  }
}
