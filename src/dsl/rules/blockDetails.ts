import type { BlockFieldNode } from '../ast.ts'
import { isValidPrice, normalizePrice } from '../price.ts'
import { normalizeRating, parseRating } from '../rating.ts'
import type { Diagnostic } from '../types.ts'

export function checkItemDetail(block: string, field: BlockFieldNode, seen: Set<string>): Diagnostic | undefined {
  const { key, value, valueRange } = field
  if (!value) return
  const base = { ...valueRange, severity: 'warning' as const }
  if (block === 'services' && key === 'price' && !isValidPrice(value)) {
    const fixed = normalizePrice(value)
    return {
      ...base, code: 'price-not-number',
      message: fixed
        ? `Цену пишите числом, без валюты: ${fixed}. Знак ₽ сайт добавит сам (валюта — поле currency в шапке)`
        : 'Цену пишите числом: 1500, «от 1500» или «1500–2000»; валюта задаётся в шапке полем currency',
      fix: fixed ? { label: `Заменить на ${fixed}`, replace: fixed } : undefined,
    }
  }
  if (block === 'reviews' && key === 'rating' && parseRating(value) === null) {
    const fixed = normalizeRating(value)
    return {
      ...base, code: 'rating-invalid',
      message: fixed
        ? `Оценку пишите числом от 1 до 5: ${fixed}. Звёзды сайт нарисует сам`
        : 'Оценка — целое число от 1 до 5. Сейчас она не покажется на сайте',
      fix: fixed ? { label: `Заменить на ${fixed}`, replace: String(fixed) } : undefined,
    }
  }
  if (block === 'services' && key === 'title') {
    const title = value.trim().toLowerCase()
    if (!seen.has(title)) {
      seen.add(title)
      return
    }
    return { ...base, code: 'duplicate-service', message: `Услуга «${value}» уже есть выше — клиенту будет непонятно, какая цена верная` }
  }
  if (block === 'amenities' && key === 'key') {
    if (!seen.has(value)) {
      seen.add(value)
      return
    }
    return { ...base, code: 'amenity-duplicate', message: `Удобство «${value}» уже есть в этом блоке — второе покажется ещё раз` }
  }
}
