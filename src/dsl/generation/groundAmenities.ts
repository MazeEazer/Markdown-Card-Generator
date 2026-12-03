import { AMENITIES } from '../schema/amenities.ts'
import type { DocumentJson } from '../schema/document.ts'
import { letters } from './words.ts'

export const UNGROUNDED_AMENITY = 'ungrounded-amenity'
export const UNGROUNDED_AMENITY_TEXT = 'ungrounded-amenity-text'

const NEGATED = /(?:^|\s)(?:нет|без|не|нельзя|запрещен\S*)(?=\s|$)/u

export function groundAmenities(document: DocumentJson, description: string, fixed: string[]): void {
  const clauses = letters(description).split(/[.!?;\n,]|\s+(?:но|зато|а)\s+/u)
  for (const section of document.sections) {
    if (section.type !== 'amenities') continue
    section.items = section.items.filter((item) => {
      const mentions = clauses.filter((clause) => {
        const match = AMENITIES[item.key].mention.exec(clause)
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
