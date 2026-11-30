import { letters } from './words.ts'
import type { DocumentJson } from './schema/document.ts'

/** Код в журнале (fixed_codes): удалён выдуманный отзыв или его автор, оценка, дата, которых нет в описании. */
export const UNGROUNDED_REVIEW = 'ungrounded-review'

const tokensOf = (text: string): string[] => letters(text).match(/[a-zа-я0-9]+/g) ?? []
const isNumber = (token: string) => /^\d+$/.test(token)

/** Одно слово с точностью до окончания («Ани» ≈ «Аня», «сдала» ≈ «сдал»); числа — только точно. */
function sameToken(a: string, b: string): boolean {
  if (isNumber(a) || isNumber(b)) return a === b
  if (a === b) return true
  const min = Math.min(a.length, b.length)
  if (min < 2) return false
  const need = min >= 6 ? min - 2 : Math.max(2, min - 1)
  let common = 0
  while (common < min && a[common] === b[common]) common++
  return common >= need
}

/** Длина самого длинного куска подряд идущих слов, общего для отзыва и описания. */
function longestRun(review: string[], description: string[]): number {
  let best = 0
  let previous = new Array<number>(description.length + 1).fill(0)
  for (const word of review) {
    const row = new Array<number>(description.length + 1).fill(0)
    for (let j = 1; j <= description.length; j++) {
      if (sameToken(word, description[j - 1])) {
        row[j] = previous[j - 1] + 1
        best = Math.max(best, row[j])
      }
    }
    previous = row
  }
  return best
}

/** Существенная часть отзыва есть в описании: общий кусок — не меньше половины слов отзыва (но не меньше двух). */
function textGrounded(review: string, description: string[]): boolean {
  const words = tokensOf(review)
  if (!words.length) return false
  const need = Math.max(Math.min(2, words.length), Math.ceil(words.length / 2))
  return longestRun(words, description) >= need
}

/** Каждое слово и число значения есть в описании. */
const valueGrounded = (value: string, description: string[]) => {
  const words = tokensOf(value)
  return words.length > 0 && words.every((word) => description.some((d) => sameToken(word, d)))
}

const RATING_WORDS = /оценк|звезд|★|⭐|из\s*5|\/\s*5|балл/i

export function groundReviews(document: DocumentJson, description: string, fixed: string[]): void {
  const words = tokensOf(description)
  const ratingMentioned = RATING_WORDS.test(letters(description))
  for (const section of document.sections) {
    if (section.type !== 'reviews') continue
    section.items = section.items.filter((item) => {
      if (!textGrounded(item.text, words)) {
        fixed.push(UNGROUNDED_REVIEW)
        return false
      }
      for (const key of ['author', 'date'] as const) {
        if (item[key] && !valueGrounded(item[key], words)) {
          delete item[key]
          fixed.push(UNGROUNDED_REVIEW)
        }
      }
      const digit = item.rating?.match(/\d/)?.[0]
      if (item.rating && (!digit || !ratingMentioned || !words.includes(digit))) {
        delete item.rating
        fixed.push(UNGROUNDED_REVIEW)
      }
      return true
    })
  }
}
