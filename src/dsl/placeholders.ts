import { z } from 'zod'
import { BLOCKS } from './schema/blocks.ts'
import { PLACEHOLDER_BASES, PLACEHOLDER_MARKER } from './schema/placeholder.ts'
import type { DocumentJson } from './schema/document.ts'
import { stemMatcher, wordsOf } from './words.ts'

export { PLACEHOLDER_MARKER }

/** Коды в журнале (fixed_codes): заглушка удалена, маркер отрезан от настоящего значения, пустое поле удалено. */
export const PLACEHOLDER_VALUE = 'placeholder-value'
export const PLACEHOLDER_STRIPPED = 'placeholder-stripped'
export const EMPTY_FIELD = 'empty-field'

export function isPlaceholder(value: string): boolean {
  return value.toLowerCase().includes(PLACEHOLDER_MARKER)
}

/** Основы заглушек: описания полей со свободным текстом (по ним строится «Вопрос 1 — из описания») и PLACEHOLDER_BASES. */
const TEMPLATE_BASES = new Set(
  [
    ...Object.values(PLACEHOLDER_BASES),
    'Текст',
    ...Object.values(BLOCKS).flatMap((block) =>
      Object.values((block.item?.shape ?? {}) as Record<string, z.ZodType>).flatMap((schema) => {
        const inner = schema instanceof z.ZodOptional ? (schema.unwrap() as z.ZodType) : schema
        const meta = inner.meta() as { description?: string; prose?: boolean } | undefined
        return meta?.prose && meta.description ? [meta.description] : []
      }),
    ),
  ].map((base) => base.toLowerCase()),
)

/** Значение без маркера: «Маникюр — из описания» → «Маникюр», «Из описания» → «». */
export function withoutMarker(value: string): string {
  return value.replace(/\s*[—–-]?\s*\(?\s*из описания\s*\)?[.,]?/gi, ' ').replace(/\s+/g, ' ').trim()
}

/** Короткие служебные слова — по ним не судим, есть ли значение в описании. */
const FILLER = new Set(['как', 'для', 'или', 'что', 'это', 'есть', 'можно', 'через', 'при', 'без', 'все', 'всё', 'так', 'где', 'когда', 'ваш', 'наш', 'вас', 'нас'])

/**
 * Заглушка целиком: без маркера пусто, осталась основа шаблона («Вопрос 1», «улица и дом») или текст, которого
 * нет в описании («Часто задаваемые вопросы», «Ответ на вопрос 1» — модель пересказала шаблон своими словами).
 * Иначе это настоящее значение с дописанным маркером («Маникюр с покрытием — из описания»): все значимые
 * слова — по основам — есть в описании.
 */
export function isWholePlaceholder(value: string, inDescription: (word: string) => boolean): boolean {
  const rest = withoutMarker(value)
  if (!rest || TEMPLATE_BASES.has(rest.toLowerCase().replace(/\s*\d+$/, ''))) return true
  return !wordsOf(rest)
    .filter((word) => word.length >= 3 && !FILLER.has(word))
    .every(inDescription)
}

export function cleanPlaceholderValue(
  value: string,
  inDescription: (word: string) => boolean,
  fixed: string[],
): string | undefined {
  if (/^[\s—–\-.]*$/.test(value)) {
    fixed.push(EMPTY_FIELD)
    return
  }
  if (!isPlaceholder(value)) return value
  if (isWholePlaceholder(value, inDescription)) {
    fixed.push(PLACEHOLDER_VALUE)
    return
  }
  fixed.push(PLACEHOLDER_STRIPPED)
  return withoutMarker(value)
}

export function removePlaceholders(document: DocumentJson, description: string, fixed: string[]): void {
  const inDescription = stemMatcher(description)
  const clean = (value: string) => cleanPlaceholderValue(value, inDescription, fixed)
  const fields = (object: object, skip: string[] = []) => {
    const values = object as Record<string, unknown>
    for (const [key, value] of Object.entries(values)) {
      if (typeof value !== 'string' || skip.includes(key)) continue
      const kept = clean(value)
      if (kept === undefined) delete values[key]
      else values[key] = kept
    }
  }

  fields(document, ['name'])
  if (document.contacts) fields(document.contacts)
  if (document.links) {
    document.links = document.links.filter((item) => {
      fields(item)
      return item.label && item.url
    })
  }

  for (const section of document.sections) {
    switch (section.type) {
      case 'text':
        section.content = section.content.split('\n').flatMap((line) =>
          isPlaceholder(line) ? [clean(line) ?? ''] : [line],
        ).join('\n').trim()
        break
      case 'accordion':
        section.items = section.items.filter((item) => {
          fields(item)
          return item.title && item.content
        })
        break
      case 'services':
        section.items = section.items.filter((item) => {
          fields(item)
          return item.title
        })
        break
      case 'cards':
        section.items = section.items.filter((item) => {
          fields(item)
          return item.title
        })
        break
      case 'reviews':
        section.items = section.items.filter((item) => {
          fields(item)
          return item.text
        })
        break
      case 'amenities':
        for (const item of section.items) fields(item)
        break
      case 'map':
        if (section.address) section.address = clean(section.address)
        break
    }
  }
}
