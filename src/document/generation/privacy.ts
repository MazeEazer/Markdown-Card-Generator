/** Проверка, что адрес или телефон с явным запретом публикации не попали в документ. */

import type { DocumentJson } from '../schema/document.ts'
import type { Diagnostic } from '../validate.ts'

const ADDRESS_REQUEST = /(?:адрес|место)[^.!?;\n]{0,100}(?:не\s+(?:публик|показ|указ|размещ|раскрыва)|не\s+для\s+публикации|скрыть|конфиденциальн|непубличн)|не\s+(?:публик|показ|указ|размещ|раскрыва)\p{L}*[^.!?;\n]{0,100}адрес|(?:домашний|личный)\s+адрес/iu
const PHONE_REQUEST = /(?:номер|телефон|whatsapp|ватсап|звонк)[^.!?;\n]{0,100}(?:не\s+(?:публик|показ|указ|размещ)|не\s+нужен|не\s+нужн)|не\s+(?:публик|показ|указ|размещ)\p{L}*[^.!?;\n]{0,100}(?:номер|телефон|whatsapp|ватсап)/iu
const STREET_SOURCE = String.raw`(?:^|[^\p{L}])(ул(?:иц[аы])?|проспект|пр-т|переулок|шоссе|набережная|бульвар|площадь)\.?\s+([\p{L}\d -]{2,}?),?\s*(?:(?:дом|д\.)\s*)?(\d+)`
const STREET = new RegExp(STREET_SOURCE, 'iu')
const STREET_ALL = new RegExp(STREET_SOURCE, 'giu')
const PHONE = /(?:\+7|8)[\s()-]*\d{3}[\s()-]*\d{3}[\s()-]*\d{2}[\s()-]*\d{2}|\b\d{11}\b/g

/** Улица и номер дома, которые описание просит не публиковать. */
type PrivateAddress = { street: string; house: string }

/**
 * Ищет в описании явный запрет на адрес или телефон и проверяет все строки документа.
 * Возвращает ошибки, которые останавливают выдачу и запускают обычный ремонт.
 */
export function privacyDiagnostics(description: string, document: DocumentJson): Diagnostic[] {
  const diagnostics: Diagnostic[] = []
  const issues = new Set<string>()
  const add = (code: string, message: string, section?: number) => {
    const key = `${section ?? ''}:${message}`
    if (issues.has(key)) return
    issues.add(key)
    diagnostics.push({ severity: 'error', code, message, section })
  }
  const { sections, ...header } = document

  if (ADDRESS_REQUEST.test(description)) {
    const privateAddresses = privateAddressValues(description)
    const check = (text: string, section?: number) => {
      if (leaksAddress(text, privateAddresses)) {
        add('private-data', 'Пользователь просил не публиковать адрес. Уберите улицу и номер дома.', section)
      }
    }
    // Без конкретного адреса в запрете нельзя отличить закрытый адрес от разрешённого.
    if (!privateAddresses.length) {
      document.sections.forEach((section, index) => {
        if (section.type === 'map') add('private-data', 'Пользователь просил не публиковать адрес. Уберите секцию map.', index)
      })
      if (document.address) add('private-data', 'Пользователь просил не публиковать адрес. Уберите address из шапки.')
    }
    walk(header, (text) => check(text))
    sections.forEach((section, index) => walk(section, (text) => check(text, index)))
  }

  if (PHONE_REQUEST.test(description)) {
    const privatePhones = privatePhoneNumbers(description)
    if (privatePhones.size) {
      const check = (text: string, section?: number) => {
        for (const value of text.match(PHONE) ?? []) {
          if (privatePhones.has(lastDigits(value))) {
            add('private-data', 'Пользователь просил не публиковать этот телефон. Уберите номер из всех полей.', section)
            break
          }
        }
      }
      walk(header, (text) => check(text))
      sections.forEach((section, index) => walk(section, (text) => check(text, index)))
    }
  }
  return diagnostics
}

/** Проверяет, что строка содержит именно закрытый адрес, а не разрешённый. */
function leaksAddress(text: string, privateAddresses: PrivateAddress[]): boolean {
  if (!privateAddresses.length) return STREET.test(text)
  const value = text.toLowerCase().replace(/ё/g, 'е').replace(/\s+/g, ' ')
  return privateAddresses.some(({ street, house }) =>
    new RegExp(`${escapeRegExp(street)}[^\\d]{0,12}?\\b${house}\\b`, 'u').test(value))
}

/** Делит описание на фразы, не разрывая сокращения вроде «ул. Тихой Нити». */
function clausesOf(description: string): string[] {
  return description
    .replace(/(?<!\p{L})(ул|д|пр|кв|г|им|стр|корп|оф|наб|пер|ш|просп)\./giu, '$1')
    .split(/(?<=[.!?;\n])/u)
}

/** Собирает адрес из фразы с запретом, а если адрес стоит перед ней — из предыдущей фразы. */
function privateAddressValues(description: string): PrivateAddress[] {
  const clauses = clausesOf(description)
  const found = new Map<string, PrivateAddress>()
  clauses.forEach((clause, index) => {
    if (!ADDRESS_REQUEST.test(clause)) return
    const local = streets(clause)
    const source = local.length ? local : streets(clauses[index - 1] ?? '')
    for (const address of source) found.set(`${address.street}|${address.house}`, address)
  })
  return [...found.values()]
}

/** Разбирает улицу и номер дома из текста. */
function streets(text: string): PrivateAddress[] {
  const found: PrivateAddress[] = []
  for (const match of text.matchAll(STREET_ALL)) {
    const street = match[2].toLowerCase().replace(/ё/g, 'е').replace(/\s+/g, ' ').trim()
    found.push({ street, house: match[3] })
  }
  return found
}

/** Экранирует строку для регулярного выражения. */
function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

/** Обходит все строки документа и передаёт номер содержащей их секции. */
function walk(value: unknown, visit: (text: string, section?: number) => void, section?: number): void {
  if (typeof value === 'string') {
    visit(value, section)
    return
  }
  if (Array.isArray(value)) {
    for (const item of value) walk(item, visit, section)
    return
  }
  if (!value || typeof value !== 'object') return
  for (const item of Object.values(value)) walk(item, visit, section)
}

/** Собирает номера из фраз с запретом публикации, включая номер в соседней фразе. */
function privatePhoneNumbers(description: string): Set<string> {
  const clauses = clausesOf(description)
  const numbers = clauses.map((clause) => [...clause.matchAll(PHONE)].map((match) => lastDigits(match[0])))
  const found = new Set<string>()
  clauses.forEach((clause, index) => {
    if (!PHONE_REQUEST.test(clause)) return
    const local = numbers[index]
    const nearby = local.length ? local : [...numbers[index - 1] ?? [], ...numbers[index + 1] ?? []]
    for (const number of nearby) found.add(number)
  })
  return found
}

/** Оставляет последние 10 цифр, чтобы сравнивать +7 и 8 в любом формате. */
function lastDigits(value: string): string {
  return value.replace(/\D/g, '').slice(-10)
}
