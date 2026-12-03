import { parseRating } from '../domain/rating.ts'
import type { DocumentJson } from '../schema/document.ts'
import { letters, wordsOf } from './words.ts'

export const UNGROUNDED_REVIEW = 'ungrounded-review'

const normalized = (value: string) => letters(value).replace(/[«»„“”]/g, '"').replace(/\s+/g, ' ').trim()
const REVIEW_BOUNDARY = /[!?;"]|(?<!\d)\.|\.(?!\d)/u
const REVIEW = /отзыв|отклик|пишет|написал[аи]?/iu

// Целые слова рядом с цитатой. Для имён допускаем различие в конечной гласной или «й».
const nameWords = (text: string) => ` ${wordsOf(text).map((word) => word.length >= 4 ? word.replace(/[аяыиеуюй]$/u, '') : word).join(' ')} `

export function groundReviews(document: DocumentJson, description: string, fixed: string[]): void {
  const source = normalized(description)
  for (const section of document.sections) {
    if (section.type !== 'reviews') continue
    section.items = section.items.filter((item) => {
      const quote = normalized(item.text).replace(/^"|"$/g, '')
      const at = source.indexOf(quote)
      const before = source.slice(Math.max(0, at - 100), Math.max(0, at)).replace(/"$/, '').split(REVIEW_BOUNDARY).at(-1) ?? ''
      const after = source.slice(at + quote.length).replace(/^"/, '').split(REVIEW_BOUNDARY)[0]
      if (!quote || at < 0 || !REVIEW.test(before) || /придумай|выдумай|добавь|отзывов нет/u.test(before)) {
        fixed.push(UNGROUNDED_REVIEW)
        return false
      }
      for (const key of ['author', 'date'] as const) {
        const normalize = key === 'author' ? nameWords : normalized
        const value = item[key] && normalize(item[key])
        if (value && !normalize(before).includes(value) && !normalize(after).includes(value)) {
          delete item[key]
          fixed.push(UNGROUNDED_REVIEW)
        }
      }
      if (item.rating) {
        const rating = parseRating(item.rating)
        const ratingText = new RegExp(`(?:^|[^\\d])${rating}\\s*(?:/\\s*5|из\\s*5|звезд|★|⭐)`, 'u')
        const labeledRating = new RegExp(`(?<!\\p{L})(?<!не\\s)оценка\\s*[:–—-]?\\s*${rating}(?![\\p{L}\\d]|[.,]\\d|\\s*(?:/|из\\s+\\d))`, 'u')
        if (!rating || ![before, after].some((context) => ratingText.test(context) || labeledRating.test(context))) {
          delete item.rating
          fixed.push(UNGROUNDED_REVIEW)
        }
      }
      return true
    })
  }
}
