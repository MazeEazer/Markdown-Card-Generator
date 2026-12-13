/** Проверка, что адрес или телефон с явным запретом публикации не попали в документ. */

import type { DocumentJson } from '../schema/document.ts'
import type { Diagnostic } from '../validate.ts'

const ADDRESS_REQUEST = /(?:адрес|место)[^.!?;\n]{0,100}(?:не\s+(?:публик|показ|указ|размещ|раскрыва)|не\s+для\s+публикации|скрыть|конфиденциальн|непубличн)|не\s+(?:публик|показ|указ|размещ|раскрыва)\p{L}*[^.!?;\n]{0,100}адрес|(?:домашний|личный)\s+адрес/iu
const PHONE_REQUEST = /(?:номер|телефон|whatsapp|ватсап|звонк)[^.!?;\n]{0,100}(?:не\s+(?:публик|показ|указ|размещ)|не\s+нужен|не\s+нужн)|не\s+(?:публик|показ|указ|размещ)\p{L}*[^.!?;\n]{0,100}(?:номер|телефон|whatsapp|ватсап)/iu
const STREET = /(?:^|[^\p{L}])(?:ул(?:иц[аы])?|проспект|пр-т|переулок|шоссе|набережная|бульвар|площадь)\.?\s+[\p{L}\d -]{2,},?\s*(?:д\.?\s*)?\d/iu
const PHONE = /(?:\+7|8)[\s()-]*\d{3}[\s()-]*\d{3}[\s()-]*\d{2}[\s()-]*\d{2}|\b\d{11}\b/g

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

  if (ADDRESS_REQUEST.test(description)) {
    document.sections.forEach((section, index) => {
      if (section.type === 'map') add('private-data', 'Пользователь просил не публиковать адрес. Уберите секцию map.', index)
    })
    if (document.address) add('private-data', 'Пользователь просил не публиковать адрес. Уберите address из шапки.')
    const { sections, ...header } = document
    walk(header, (text) => {
      if (STREET.test(text)) add('private-data', 'Пользователь просил не публиковать адрес. Уберите улицу и номер дома.')
    })
    sections.forEach((section, index) => walk(section, (text) => {
      if (STREET.test(text)) add('private-data', 'Пользователь просил не публиковать адрес. Уберите улицу и номер дома.', index)
    }))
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
      const { sections, ...header } = document
      walk(header, check)
      sections.forEach((section, index) => walk(section, (text) => check(text, index)))
    }
  }
  return diagnostics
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
  const clauses = description.split(/(?<=[.!?;\n])/u)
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
