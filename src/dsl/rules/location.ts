import type { BlockNode } from '../ast.ts'
import { mapQuery } from '../mapLinks.ts'
import type { Diagnostic } from '../types.ts'
import type { Rule, RuleContext } from '../validate.ts'

/** «г. Самара», «город Самара» внутри адреса. */
const CITY_IN_ADDRESS = /(?:^|[\s,])(?:г\.|город)\s*[А-ЯЁ]/

export const addressRule: Rule = ({ fields: { root } }) => {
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

export function checkMap(block: BlockNode, card: RuleContext['header']): Diagnostic[] {
  const address = block.items[0]?.fields.findLast((field) => field.key === 'address')?.value
  if (!card || mapQuery(card, address || undefined)) return []
  return [{
    ...block.nameRange, severity: 'warning', code: 'map-no-address',
    message: card.city
      ? `Для карты нужен адрес, одного города мало — карта покажет весь ${card.city}. Добавьте в шапку address: улица, дом`
      : 'Для карты нужен адрес: добавьте в шапку city: город и address: улица, дом',
  }]
}
