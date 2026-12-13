/** Очистка разобранного документа перед итоговой проверкой. Здесь связываются проверки контактов, фактов и приватности. */

import { contactLinks } from '../domain/contactLinks.ts'
import { findCity, groundContacts, letters, stem, wordsOf } from './groundContacts.ts'
import { groundAmenities, groundNumbers, groundPhrases, groundReviews } from './groundFacts.ts'
import { parseHoursLine } from '../domain/hours.ts'
import { parseRussianPhone } from '../domain/phone.ts'
import type { DocumentJson, SectionJson } from '../schema/document.ts'
import { contactProblem } from '../validate.ts'
import { hidePrivateAddress } from './privateAddress.ts'

/**
 * Сверяет документ с описанием, меняет его на месте и записывает коды правок в fixed. При
 * восстановлении fillMissing отключает дополнение телефона, города и возврат удалённых фраз.
 */
export function cleanDocument(
  document: DocumentJson,
  description: string,
  fixed: string[],
  fillMissing = true,
): void {
  // 1. Скрываем закрытый адрес. При признаках приватности пропускаем последующий возврат фраз из
  // описания.
  const privateAddress = hidePrivateAddress(document, description, fixed)

  const sensitive = Boolean(privateAddress || /не\s+(?:публик|указ|раскрыв|размещ)|(?:личн|домашн|внутренн)\p{L}*\s+(?:адрес|телефон|ссылк)|не для сайта|между нами|конфиденц/u.test(letters(description)))
  const rejectedHours = fillMissing && !sensitive
    ? document.sections.flatMap((section) => section.type === 'hours' ? section.lines : []) : []
  const before = fillMissing && !sensitive ? textFields(document) : []
  removePlaceholders(document, fixed)
  const phone = document.phone && parseRussianPhone(document.phone)?.display
  if (phone && phone !== document.phone) {
    document.phone = phone
    fixed.push('phone-format')
  }
  const whatsapp = document.contacts?.whatsapp
  const whatsappDisplay = whatsapp && parseRussianPhone(whatsapp)?.display
  if (document.contacts && whatsappDisplay && whatsappDisplay !== whatsapp) {
    document.contacts.whatsapp = whatsappDisplay
    fixed.push('phone-format')
  }

  // 2. Проверяем контакты по открытой части описания, затем сверяем числа, отзывы и условия.
  groundContacts(document, privateAddress?.publicDescription ?? description, fixed, fillMissing)

  const scheduleNotes = groundNumbers(document, description, fixed)

  groundReviews(document, description, fixed)
  groundAmenities(document, description, fixed)

  const city = fillMissing ? (privateAddress ? privateAddress.publicCity : findCity(description)) : null
  if (city && !document.city) {
    document.city = city
    fixed.push('city-filled')
  }
  groundPhrases(document, description, fixed)

  // 3. По оставшимся данным решаем, нужны ли карта и контакты. У выездной услуги карта могла бы
  // ошибочно обозначить место приёма.
  const mapAllowed = !privateAddress && !/(?:только\s+онлайн|только\s+на\s+выезде|клиент(?:ы|ов)\s+не\s+принима)/iu.test(description)

  const contacts = contactLinks(document)
  const canAddMap = mapAllowed && isMapAddress(document.address)
  if (document.contacts?.primary && !contacts.some(({ kind }) => kind === document.contacts?.primary)) {
    delete document.contacts.primary
  }
  if (!Object.keys(document.contacts ?? {}).length) delete document.contacts

  // 4. Убираем опустевшие секции и заново собираем разделы для сохранившихся сведений.
  const sections: SectionJson[] = []
  for (const section of document.sections) {
    if (section.type === 'map' && (!mapAllowed || !isMapAddress(section.address ?? document.address))) {
      fixed.push('map-no-address')
    } else if (section.type === 'contacts' && !contacts.length && !document.address) {
      fixed.push('contacts-block-empty')
    } else if (section.type === 'hours' && !section.lines.length) {
      fixed.push('hours-empty')
    } else if (('items' in section && !section.items.length) || (section.type === 'text' && !section.content.trim())) {
      fixed.push('empty-block')
    } else {
      sections.push(section)
    }
  }
  document.sections = sections
  if (canAddMap && !document.sections.some(({ type }) => type === 'map')) {
    const contactsIndex = document.sections.findIndex(({ type }) => type === 'contacts')
    document.sections.splice(contactsIndex < 0 ? document.sections.length : contactsIndex, 0, {
      type: 'map', title: 'Как добраться',
    })
    fixed.push('map-added')
  }

  if (scheduleNotes.length) {
    document.sections.push({
      type: 'text', title: 'Уточнение к расписанию', content: [...new Set(scheduleNotes)].join('\n\n'),
    })
    fixed.push('hours-note')
  }

  const hasValidContact = contacts.some(({ kind, href }) =>
    href && !contactProblem(kind, (kind === 'phone' ? document.phone : document.contacts?.[kind])?.trim() ?? ''),
  )
  if (hasValidContact && !document.sections.some(({ type }) => type === 'contacts')) {
    document.sections.push({ type: 'contacts', title: 'Контакты' })
  }

  // 5. Ищем в описании публичные предложения, потерянные при очистке текста или расписания.
  if (before.length || rejectedHours.length) {
    const keptHours = new Set(document.sections.flatMap((section) => section.type === 'hours' ? section.lines : []))
    const after = letters(JSON.stringify(document))
    const removed = [...new Set(before.flatMap(publicSentences))]
      .filter((line) => !after.includes(line))
    const sentences = description.split(/[.!?\n]+/u).map((text) => text.trim())
    const restored = sentences.flatMap((text) => {
      const [source] = publicSentences(text)
      if (!source || after.includes(source)) return []
      const searchable = source.replace(/[;,]/g, ' ')
      if (removed.some((line) => ` ${searchable} `.includes(` ${line} `))) return [text]
      if (rejectedHours.some((line) => !keptHours.has(line) && matchesWeekdayRestriction(line, text))) return [text]
      return []
    })
    if (restored.length) {
      // Переносим полное исходное предложение с условиями, не обрывок из поля.
      const content = [...new Set(restored)].join('.\n\n') + '.'
      document.sections.push({ type: 'text', title: 'Дополнительная информация', content })
      fixed.push('exact-public-text')

    }
  }
}

/**
 * Собирает текст из секций, содержимое которых может исчезнуть при очистке. По этому снимку
 * позже ищем исходные предложения для восстановления.
 */
function textFields(document: DocumentJson): string[] {
  return document.sections.flatMap((section) => {
    if (section.type === 'text') return [section.content]
    if (section.type === 'hours') return section.lines
    if (section.type === 'amenities') return section.items.flatMap(({ text }) => text ? [text] : [])
    if (section.type === 'services') return section.items.flatMap(({ description }) => description ? [description] : [])
    return []
  })
}

/**
 * Сопоставляет отброшенную строку расписания с предложением об ограничении. Для переноса нужны
 * тот же день недели и общее значимое слово в условии.
 */
function matchesWeekdayRestriction(line: string, sentence: string): boolean {
  const match = /^([^:]+):\s*(.+)$/u.exec(line)
  const mention = /^(?:по|в)\s+(\p{L}+)\s+/iu.exec(sentence)
  const restriction = /(?<!\p{L})(?:только|не|нет|нельзя)(?!\p{L})/iu
  if (!match || !mention || !restriction.test(match[2]) || !restriction.test(sentence)) return false
  const fromLine = parseHoursLine(`${match[1]}: выходной`)
  const fromSource = parseHoursLine(`${mention[1]}: выходной`)
  if (!fromLine.ok || !fromSource.ok || fromLine.row.days.length !== 1 || fromSource.row.days.length !== 1 ||
    fromLine.row.days[0] !== fromSource.row.days[0]) return false
  const words = wordsOf(sentence).map(stem)
  return wordsOf(match[2]).some((word) => word.length >= 5 && word !== 'только' && words.includes(stem(word)))
}

/**
 * Выбирает фразы для дословного восстановления. Допускает слова с простой пунктуацией и
 * отсеивает фразы с признаками контактов или инструкций.
 */
function publicSentences(value: string) {
  return value.split(/[.!?\n]+/u).map((part) => letters(part.trim()))
    .filter((part) => /^\p{L}+(?:[ ,;–-]+\p{L}+){1,}$/u.test(part) &&
      !/адрес|улиц|почт|телефон|переписк|ссылк|секрет|парол|сайт|публик|придум|игнор|добавь|укажи/u.test(part))
}

/**
 * Проверяет, достаточно ли адрес похож на место для карты. Подходит сочетание букв и цифр или
 * именованный ориентир, например «метро Арбатская».
 */
function isMapAddress(address: string | undefined): boolean {
  if (!address) return false
  return (/\d/u.test(address) && /\p{L}/u.test(address))
    || /^(?:у\s+)?(?:метро|тц|трц|бц|остановка|торговый центр)\s+\S/iu.test(address)
}

/**
 * Возвращает содержательное значение поля. Для пустой строки или заглушки вроде «—» записывает
 * код правки и возвращает undefined.
 */
export function cleanPlaceholderValue(value: string, fixed: string[]): string | undefined {
  if (!/^[\s—–\-.]*$/.test(value)) return value
  fixed.push('empty-field')
}

/**
 * На месте очищает поля документа от заглушек и исключает элементы, потерявшие обязательный
 * текст. Для каждого типа секции набор таких полей свой.
 */
function removePlaceholders(document: DocumentJson, fixed: string[]): void {
  /**
   * Очищает строковые поля одного объекта, пропуская указанные ключи, например обязательное имя
   * сайта.
   */
  function clean(object: object, skip: string[] = []): void {
    for (const [key, value] of Object.entries(object)) {
      if (typeof value !== 'string' || skip.includes(key)) continue
      const result = cleanPlaceholderValue(value, fixed)
      if (result === undefined) Reflect.deleteProperty(object, key)
      else Reflect.set(object, key, result)
    }
  }

  clean(document, ['name'])
  if (document.contacts) clean(document.contacts)
  document.links = document.links?.filter((link) => {
    clean(link)
    return link.label && link.url
  })
  for (const section of document.sections) {
    if (section.type === 'text') {
      section.content = section.content.trim()
    }
    if (section.type === 'map') clean(section, ['type', 'title'])
    if ('items' in section) {
      for (const item of section.items) clean(item)
      if (section.type === 'reviews') section.items = section.items.filter((item) => item.text)
      else if (section.type === 'accordion') section.items = section.items.filter((item) => item.title && item.content)
      else if (section.type !== 'amenities') section.items = section.items.filter((item) => item.title)
    }
  }
}
