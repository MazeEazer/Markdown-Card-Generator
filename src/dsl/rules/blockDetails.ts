import type { BlockNode } from '../ast.ts'
import { isValidPrice, normalizePrice } from '../price.ts'
import { normalizeRating, parseRating } from '../rating.ts'
import { AMENITY_KEYS } from '../schema/amenities.ts'
import type { Diagnostic } from '../types.ts'
import type { Rule } from '../validate.ts'

function checkServices(block: BlockNode, seen: Set<string>, diagnostics: Diagnostic[]): void {
  for (const item of block.items) {
    const field = (key: string) => item.fields.find((f) => f.key === key)
    const title = field('title')
    const price = field('price')

    if (price?.value && !isValidPrice(price.value)) {
      const fixed = normalizePrice(price.value)
      diagnostics.push({
        ...price.valueRange,
        severity: 'warning',
        code: 'price-not-number',
        message: fixed
          ? `Цену пишите числом, без валюты: ${fixed}. Знак ₽ сайт добавит сам (валюта — поле currency в шапке)`
          : 'Цену пишите числом: 1500, «от 1500» или «1500–2000»; валюта задаётся в шапке полем currency',
        fix: fixed ? { label: `Заменить на ${fixed}`, replace: fixed } : undefined,
      })
    }

    if (!title?.value) continue
    const key = title.value.trim().toLowerCase()
    if (seen.has(key)) {
      diagnostics.push({
        ...title.valueRange,
        severity: 'warning',
        code: 'duplicate-service',
        message: `Услуга «${title.value}» уже есть выше — клиенту будет непонятно, какая цена верная`,
      })
    }
    seen.add(key)
  }
}

function checkReviews(block: BlockNode, diagnostics: Diagnostic[]): void {
  for (const item of block.items) {
    const rating = item.fields.find((field) => field.key === 'rating')
    if (!rating?.value || parseRating(rating.value) !== null) continue

    const fixed = normalizeRating(rating.value)
    diagnostics.push({
      ...rating.valueRange,
      severity: 'warning',
      code: 'rating-invalid',
      message: fixed
        ? `Оценку пишите числом от 1 до 5: ${fixed}. Звёзды сайт нарисует сам`
        : 'Оценка — целое число от 1 до 5. Сейчас она не покажется на сайте',
      fix: fixed ? { label: `Заменить на ${fixed}`, replace: String(fixed) } : undefined,
    })
  }
}

function checkAmenities(block: BlockNode, diagnostics: Diagnostic[]): void {
  const seen = new Set<string>()
  for (const item of block.items) {
    const field = item.fields.find((field) => field.key === 'key')
    if (!field?.value || !(AMENITY_KEYS as readonly string[]).includes(field.value)) continue
    if (seen.has(field.value)) {
      diagnostics.push({
        ...field.valueRange, severity: 'warning', code: 'amenity-duplicate',
        message: `Удобство «${field.value}» уже есть в этом блоке — второе покажется ещё раз`,
      })
    }
    seen.add(field.value)
  }
}

export const blockDetailsRule: Rule = ({ ast }) => {
  const diagnostics: Diagnostic[] = []
  const services = new Set<string>()
  for (const block of ast.sections.flatMap(({ blocks }) => blocks)) {
    switch (block.name) {
      case 'services': checkServices(block, services, diagnostics); break
      case 'reviews': checkReviews(block, diagnostics); break
      case 'amenities': checkAmenities(block, diagnostics); break
    }
  }
  return diagnostics
}
