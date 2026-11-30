import { parseRating } from './rating.ts'
import type { DocumentJson } from './schema/document.ts'
import { letters } from './words.ts'

export const UNGROUNDED_REVIEW = 'ungrounded-review'

const normalized = (value: string) => letters(value).replace(/\s+/g, ' ').trim()
const REVIEW = /отзыв|отклик|пишет|написал[аи]?/iu

export function groundReviews(document: DocumentJson, description: string, fixed: string[]): void {
  const source = normalized(description)
  for (const section of document.sections) {
    if (section.type !== 'reviews') continue
    section.items = section.items.filter((item) => {
      const quote = normalized(item.text).replace(/^[«“"]|[»”"]$/g, '')
      const at = source.indexOf(quote)
      const before = source.slice(Math.max(0, at - 100), Math.max(0, at)).replace(/[«“"]$/, '').split(/[.!?;«»“”"]/).at(-1) ?? ''
      const after = source.slice(at + quote.length).replace(/^[»”"]/, '').split(/[.!?;«»“”"]/)[0]
      if (!quote || at < 0 || !REVIEW.test(before) || /придумай|выдумай|добавь|отзывов нет/u.test(before)) {
        fixed.push(UNGROUNDED_REVIEW)
        return false
      }
      for (const key of ['author', 'date'] as const) {
        if (item[key] && !before.includes(normalized(item[key])) && !after.includes(normalized(item[key]))) {
          delete item[key]
          fixed.push(UNGROUNDED_REVIEW)
        }
      }
      if (item.rating) {
        const rating = parseRating(item.rating)
        const ratingText = new RegExp(`(?:^|[^\\d])${rating}\\s*(?:/\\s*5|из\\s*5|звезд|★|⭐)`, 'u')
        if (!rating || !ratingText.test(before) && !ratingText.test(after)) {
          delete item.rating
          fixed.push(UNGROUNDED_REVIEW)
        }
      }
      return true
    })
  }
}
