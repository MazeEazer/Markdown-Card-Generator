import { mapQuery } from '../mapLinks.ts'
import type { Rule } from '../validate.ts'

/** «г. Самара», «город Самара» внутри адреса. */
const CITY_IN_ADDRESS = /(?:^|[\s,])(?:г\.|город)\s*[А-ЯЁ]/

const addressRule: Rule = ({ fields: { root } }) => {
  const address = root.get('address')
  // location — старое поле «город или район одной строкой», его тоже считаем городом
  if (!address || root.has('city') || root.has('location')) return []

  const hint = CITY_IN_ADDRESS.test(address.value)
    ? 'Похоже, город написан в адресе — перенесите его в поле city'
    : 'Без него адрес на карте и в поиске может найтись в другом городе'
  return [
    {
      ...address.valueRange,
      severity: 'warning',
      code: 'address-without-city',
      message: `Укажите город (city). ${hint}`,
    },
  ]
}

const mapRule: Rule = ({ ast, header: card }) => {
  if (!card) return []

  return ast.sections.flatMap((section) =>
    section.blocks
      .filter((block) => block.name === 'map')
      .filter((block) => {
        const own = block.items[0]?.fields.findLast((field) => field.key === 'address')?.value
        return !mapQuery(card, own || undefined)
      })
      .map((block) => ({
        ...block.nameRange,
        severity: 'warning' as const,
        code: 'map-no-address',
        message: card.city
          ? `Для карты нужен адрес, одного города мало — карта покажет весь ${card.city}. Добавьте в шапку address: улица, дом`
          : 'Для карты нужен адрес: добавьте в шапку city: город и address: улица, дом',
      })),
  )
}

export const locationRule: Rule = (context) => [...addressRule(context), ...mapRule(context)]
