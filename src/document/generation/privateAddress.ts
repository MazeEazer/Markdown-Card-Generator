/** Фильтр закрытого адреса в начале очистки документа. Учитывает как поля карты, так и свободный текст и ссылки. */

import type { DocumentJson } from '../schema/document.ts'
import { findCities, stem, wordsOf } from './groundContacts.ts'

// Указание о приватности может стоять до адреса или после него, например «адрес только для
// переписки».
const PRIVATE = /адрес[\s,:—-]+(?:не\s+(?:публик\p{L}*|указ\p{L}*|размещ\p{L}*|показ\p{L}*|раскрыва\p{L}*)|только\s+для\s+(?:почты|корреспонденции|переписки)|не для публикации|скрыть|конфиденциальн\p{L}*|непубличн\p{L}*)|не\s+(?:публик\p{L}*|указ\p{L}*|размещ\p{L}*|показ\p{L}*|раскрыва\p{L}*)\s+(?:(?:этот|мой|домашний)\s+)?адрес|(?<!\p{L})(?:домашний|личный|непубличный|конфиденциальный)\s+адрес|(?:только\s+)?для\s+корреспонденции|(?<!\p{L})адрес(?!\p{L})(?=[^!?;\n]*?[,.:—]\s*(?:на\s+сайте\s+)?его\s+не\s+(?:публик|указ|размещ|показ|раскрыва))/iu
const STREET = /(?<!\p{L})(?:ул(?:иц[аеуы])?|проспект\p{L}*|пр-т|пер(?:еулок\p{L}*)?|шоссе|наб(?:ережн\p{L}*)?|бульвар\p{L}*|пл(?:ощадь)?)\.?\s+([\p{L}\d -]+?)(?:\s*,\s*|\s+)(?:(?:дом|д\.)\s*)?\d/giu
const LANDMARK = /(?<!\p{L})(?:метро|тц|трц|бц)\s+[«"]?([\p{L}-]{3,})/giu
const BARE_STREET = /([\p{L}-]{3,})(?:\s*,\s*|\s+)(?:(?:дом|д\.)\s*)?\d/u

const PUBLIC_LABEL = /(?<!\p{L})публичн\p{L}*\s+(?:адрес|город)|(?:адрес|город)\p{L}*(?:\s+работы)?\s+для сайта/iu
const PUBLIC_CITY_PERMISSION = /(?:^|,)\s*([\p{Lu}][\p{L} -]*?)\s+(?:можно|разрешено)\s+(?:публиковать|указать на сайте)\s*$/u
const PRIVATE_CITY_PERMISSION = /(?:^|,)\s*([\p{Lu}][\p{L} -]*?)\s+не\s+(?:публиковать|указывать|раскрывать)\s*$/u
const PUBLIC_CITY_INSTRUCTION = /,\s*город\s+(?:укажи(?:те)?|указать)\s+на сайте\s*$/iu
const PUBLIC_PLACE = /город(?: работы| обслуживания)?\s*:|(?:работа|принима|находим|мастерская|студия|офис|барбершоп|салон|магазин|кафе)[^.!?;]*?\sв\s/iu
// Точка в сокращениях «ул.» и «д.» не отделяет адрес от относящегося к нему запрета.
const CLAUSE_BOUNDARY = /[!?;\n]+|\.(?=\s|$)(?<!(?<!\p{L})(?:ул|г|д|кв|пер|просп)\.)/iu
const ADDRESS_CITY = /(?:^|[:—–])\s*(?:г\.?\s+)?([\p{Lu}][\p{L}-]*(?:[ -][\p{Lu}][\p{L}-]*)*)\s*,/u

/**
 * По описанию определяет, требуется ли скрыть адрес. При запрете очищает документ, отмечает
 * правку и возвращает открытые фразы и однозначный публичный город для дальнейших проверок.
 */
export function hidePrivateAddress(document: DocumentJson, description: string, fixed: string[]) {
  if (!PRIVATE.test(description)) return null

  // 1. Отбираем публичные фрагменты. Адрес рядом с запретом тоже считаем закрытым, если он явно
  // не помечен как публичный.
  const clauses = description.split(CLAUSE_BOUNDARY)
  const publicClauses = clauses.filter((clause, index) => !PRIVATE.test(clause) &&
    !(streetNames(clause).length && !PUBLIC_LABEL.test(clause) &&
      (PRIVATE.test(clauses[index - 1] ?? '') || PRIVATE.test(clauses[index + 1] ?? ''))))
  const publicPlaces = publicClauses.filter((clause) =>
    (PUBLIC_LABEL.test(clause) || PUBLIC_PLACE.test(clause) ||
      (PUBLIC_CITY_INSTRUCTION.test(clause) && findCities(clause).length === 1)) &&
    (!streetNames(clause).length || PUBLIC_LABEL.test(clause)))
    .map((clause) => clause.replace(/https?:\/\/\S+|[\w.+-]+@[\w.-]+/gi, ''))
  const publicCities = new Set(publicPlaces.flatMap(findCities))
  const explicitCities = publicClauses.flatMap((clause) => {
    const name = PUBLIC_CITY_PERMISSION.exec(clause.trim())?.[1]
    return name && /^(?:\p{Lu}[^\s]*)(?:[ -]\p{Lu}[^\s]*)*$/u.test(name) ? [name] : []
  })
  const deniedCities = clauses.flatMap((clause) => {
    const name = PRIVATE_CITY_PERMISSION.exec(clause.trim())?.[1]
    return name ? [name] : []
  })
  // 2. Сопоставляем разрешения и запреты на публикацию города. Прямой запрет имеет приоритет.
  const cityKey = (name: string) => wordsOf(name).join(' ')
  for (const name of explicitCities) for (const city of findCities(name)) {
    if (cityKey(city) === cityKey(name)) publicCities.add(city)
  }
  const deniedKeys = new Set(deniedCities.map(cityKey))
  for (const city of publicCities) if (deniedKeys.has(cityKey(city))) publicCities.delete(city)
  const publicKeys = new Set([...publicCities, ...explicitCities].map(cityKey).filter((key) => !deniedKeys.has(key)))
  const hiddenCities = new Set(findCities(description).filter((city) => !publicKeys.has(cityKey(city))))
  /**
   * Проверяет, разрешено ли сохранить название города из адреса или документа с учётом явного
   * запрета и публичных фраз описания.
   */
  const namesPublicCity = (city: string) => {
    const words = cityKey(city)
    return words && !deniedKeys.has(words) &&
      (publicKeys.has(words) || publicPlaces.some((clause) => ` ${cityKey(clause)} `.includes(` ${words} `)))
  }
  const originalCity = document.city
  const cityMatches = originalCity ? findCities(originalCity) : []
  const publicCity = originalCity && (publicKeys.has(cityKey(originalCity)) || (cityMatches.length
    ? cityMatches.every((city) => publicKeys.has(cityKey(city)))
    : namesPublicCity(originalCity)))
  if (originalCity && !publicCity) delete document.city

  // 3. Собираем названия улиц, ориентиров и закрытых городов для поиска их копий в других полях.
  const addresses = [document.address]
  for (const section of document.sections) {
    if (section.type === 'map') addresses.push(section.address)
  }
  const streets = streetNames(description)
  for (const address of addresses) {
    if (!address) continue
    const names = streetNames(address)
    if (names.length) streets.push(...names)
    else {
      const bare = address.match(BARE_STREET)
      if (bare) streets.push(bare[1])
    }
  }
  for (const context of description.split(PRIVATE).slice(1)) {
    const bare = context.split(/[.!?;\n]/u)[0].match(BARE_STREET)
    if (bare) streets.push(bare[1])
  }
  for (const address of [...addresses, ...clauses.filter((clause) => streetNames(clause).length)]) {
    const city = address?.match(ADDRESS_CITY)?.[1]
    if (city && !findCities(city).length && !namesPublicCity(city)) streets.push(city)
  }
  if (originalCity && !publicCity && !cityMatches.length) streets.push(originalCity)
  const names = [...streets, ...deniedCities].map((street) => wordsOf(street).map(stem)).filter((words) => words.length)
  delete document.address
  document.sections = document.sections.filter((section) => section.type !== 'map')

  /**
   * Убирает строки с признаками закрытого места во вложенных полях сайта, в том числе в
   * описаниях услуг и ответах FAQ.
   */
  function scrub(node: object): void {
    for (const [key, value] of Object.entries(node)) {
      if (typeof value === 'string') {
        const publicLines: string[] = []
        for (const line of value.split('\n')) {
          if (!containsPrivatePlace(line, names, hiddenCities)) publicLines.push(line)
        }
        Reflect.set(node, key, publicLines.join('\n'))
      } else if (value && typeof value === 'object') {
        scrub(value)
      }
    }
  }

  // 4. Очищаем все поля и восполняем обязательные подписи, если они целиком состояли из закрытых
  // данных.
  scrub(document)
  if (!document.name.trim()) document.name = 'Сайт'
  for (const section of document.sections) if (!section.title.trim()) section.title = 'Раздел'
  fixed.push('private-address-hidden')
  return {
    publicDescription: publicClauses.join('. '),
    publicCity: publicCities.size === 1 && publicKeys.size === 1 ? [...publicCities][0] : null,
  }
}

/**
 * Извлекает из адреса названия улиц с номером дома и именованных ориентиров для поиска повторных
 * упоминаний.
 */
function streetNames(address: string): string[] {
  return [...address.matchAll(STREET), ...address.matchAll(LANDMARK)].map((match) => match[1])
}

/**
 * Ищет в строке адрес, закрытый город или последовательность основ из названия улицы. Декодирует
 * фрагменты URL, где тот же адрес может быть записан через проценты.
 */
function containsPrivatePlace(line: string, names: string[][], cities: ReadonlySet<string>): boolean {
  const text = line.replace(/(?:%[\da-f]{2})+/gi, (encoded) => {
    try { return decodeURIComponent(encoded) } catch { return encoded }
  }).replace(/[+*_`]/g, (char) => char === '+' ? ' ' : '')
  if (PRIVATE.test(text) || text.match(STREET) || (cities.size && findCities(text).some((city) => cities.has(city)))) return true
  const words = wordsOf(text).map(stem)
  for (const name of names) {
    for (let start = 0; start + name.length <= words.length; start++) {
      if (name.every((word, offset) => word === words[start + offset])) return true
    }
  }
  return false
}
