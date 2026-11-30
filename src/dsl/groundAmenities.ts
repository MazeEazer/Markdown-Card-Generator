import { AMENITIES } from './schema/amenities.ts'
import type { DocumentJson } from './schema/document.ts'
import { letters } from './words.ts'

export const UNGROUNDED_AMENITY = 'ungrounded-amenity'
export const UNGROUNDED_AMENITY_TEXT = 'ungrounded-amenity-text'

const numbersIn = (text: string) => text.match(/\d+/g)?.map((n) => String(Number(n))) ?? []

export function groundAmenities(document: DocumentJson, description: string, fixed: string[]): void {
  const lower = letters(description)
  const numbers = new Set(numbersIn(description))
  for (const section of document.sections) {
    if (section.type !== 'amenities') continue
    section.items = section.items.filter((item) => {
      if (!AMENITIES[item.key].phrases.some((phrase) => phrase.test(lower))) {
        fixed.push(UNGROUNDED_AMENITY)
        return false
      }
      if (item.text && numbersIn(item.text).some((n) => !numbers.has(n))) {
        delete item.text
        fixed.push(UNGROUNDED_AMENITY_TEXT)
      }
      return true
    })
  }
}
