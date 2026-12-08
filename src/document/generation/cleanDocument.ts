import { contactLinks } from '../domain/contactLinks.ts'
import { findCity, groundContacts, letters, stem, wordsOf } from './groundContacts.ts'
import { groundAmenities, groundNumbers, groundPhrases, groundReviews } from './groundFacts.ts'
import { parseHoursLine } from '../domain/hours.ts'
import { parseRussianPhone } from '../domain/phone.ts'
import type { DocumentJson, SectionJson } from '../schema/document.ts'
import { contactProblem } from '../validate.ts'
import { hidePrivateAddress } from './privateAddress.ts'

/** Zod уже создал отдельный объект. Меняем его на месте до сборки MD Card. */
export function cleanDocument(
  document: DocumentJson,
  description: string,
  fixed: string[],
  fillMissing = true,
  experiment?: {
    mode: 'current' | 'minimal' | 'gentle'
    audit?: (stage: string, document: DocumentJson) => void
    legacyPlaceholders?: boolean
    decodedText?: string[]
  },
): void {
  const audit = (stage: string) => experiment?.audit?.(stage, document)
  audit('decoded')
  const privateAddress = hidePrivateAddress(document, description, fixed)
  audit('private-address')
  // Экспериментальные режимы не ослабляют обработку явно закрытого источника.
  const sensitive = Boolean(privateAddress || /не\s+(?:публик|указ|раскрыв|размещ)|(?:личн|домашн|внутренн)\p{L}*\s+(?:адрес|телефон|ссылк)|не для сайта|между нами|конфиденц/u.test(letters(description)))
  const rejectedHours = experiment?.mode === 'gentle' && !sensitive
    ? document.sections.flatMap((section) => section.type === 'hours' ? section.lines : []) : []
  const before = experiment?.mode === 'gentle' && !sensitive ? textFields(document) : []
  const minimal = experiment?.mode === 'minimal' && !sensitive
  removePlaceholders(document, description, fixed, experiment?.legacyPlaceholders ?? true)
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
  audit('format-and-placeholders')
  groundContacts(document, privateAddress?.publicDescription ?? description, fixed, fillMissing)
  audit('contacts')
  const scheduleNotes = groundNumbers(document, description, fixed, !minimal, experiment?.legacyPlaceholders === false)
  audit('prices-and-hours')
  if (!minimal) {
    groundReviews(document, description, fixed)
    audit('reviews')
    groundAmenities(document, description, fixed)
    audit('amenities')
  }

  const city = fillMissing ? (privateAddress ? privateAddress.publicCity : findCity(description)) : null
  if (city && !document.city) {
    document.city = city
    fixed.push('city-filled')
  }
  if (!minimal) groundPhrases(document, description, fixed, experiment?.legacyPlaceholders === false)
  audit('conditions')

  const mapAllowed = !privateAddress && !/(?:только\s+онлайн|только\s+на\s+выезде|клиент(?:ы|ов)\s+не\s+принима)/iu.test(description)

  const contacts = contactLinks(document)
  const canAddMap = mapAllowed && isMapAddress(document.address)
  if (document.contacts?.primary && !contacts.some(({ kind }) => kind === document.contacts?.primary)) {
    delete document.contacts.primary
  }
  if (!Object.keys(document.contacts ?? {}).length) delete document.contacts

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
  audit('blocks')
  const unknownAmenities = experiment?.mode === 'gentle' && !sensitive ? experiment.decodedText ?? [] : []
  if (before.length || unknownAmenities.length || rejectedHours.length) {
    const keptHours = new Set(document.sections.flatMap((section) => section.type === 'hours' ? section.lines : []))
    const after = letters(JSON.stringify(document))
    const removed = [...new Set(before.flatMap(publicSentences))]
      .filter((line) => !after.includes(line))
    const sentences = description.split(/[.!?\n]+/u).map((text) => text.trim())
    const restored = sentences.flatMap((text, index) => {
      const [source] = publicSentences(text)
      if (!source || after.includes(source)) return []
      const searchable = source.replace(/[;,]/g, ' ')
      if (removed.some((line) => ` ${searchable} `.includes(` ${line} `))) return [text]
      if (rejectedHours.some((line) => !keptHours.has(line) && matchesWeekdayRestriction(line, text))) return [text]
      if (!unknownAmenities.some((item) => sharesAmenityPhrase(item, source))) return []
      // У указательного оборота сохраняем дословный контекст места или объекта.
      if (/^(?:там же|здесь же)(?!\p{L})/iu.test(text)) {
        const previous = sentences[index - 1]
        return previous && publicSentences(previous).length ? [previous, text] : []
      }
      return [text]
    })
    if (restored.length) {
      // Переносим полное исходное предложение с условиями, не обрывок из поля.
      const content = [...new Set(restored)].join('.\n\n') + '.'
      document.sections.push({ type: 'text', title: 'Дополнительная информация', content })
      fixed.push('exact-public-text')
      audit('exact-public-text')
    }
  }
}

function textFields(document: DocumentJson): string[] {
  return document.sections.flatMap((section) => {
    if (section.type === 'text') return [section.content]
    if (section.type === 'hours') return section.lines
    if (section.type === 'amenities') return section.items.flatMap(({ text }) => text ? [text] : [])
    if (section.type === 'services') return section.items.flatMap(({ description }) => description ? [description] : [])
    return []
  })
}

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

function sharesAmenityPhrase(item: string, source: string): boolean {
  // Сравниваем без пунктуации: «раздевалка и душ, кондиционер» содержит «душ».
  const [plain] = publicSentences(item)
  const phrase = words(plain ?? item)
  if (phrase.length < 3) return false
  const haystack = ` ${words(source)} `
  if (haystack.includes(` ${phrase} `)) return true
  const parts = phrase.split(' ')
  return parts.some((_, index) => {
    const window = parts.slice(index, index + 4)
    return window.filter((word) => word.length >= 4).length >= 3 &&
      haystack.includes(` ${window.join(' ')} `)
  })
}

function words(value: string): string {
  return value.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim()
}

function publicSentences(value: string) {
  return value.split(/[.!?\n]+/u).map((part) => letters(part.trim()))
    .filter((part) => /^\p{L}+(?:[ ,;–-]+\p{L}+){1,}$/u.test(part) &&
      !/адрес|улиц|почт|телефон|переписк|ссылк|секрет|парол|сайт|публик|придум|игнор|добавь|укажи/u.test(part))
}

function isMapAddress(address: string | undefined): boolean {
  if (!address) return false
  return (/\d/u.test(address) && /\p{L}/u.test(address))
    || /^(?:у\s+)?(?:метро|тц|трц|бц|остановка|торговый центр)\s+\S/iu.test(address)
}

const LEGACY_MARKER = /(?:^|\s|[—–-])из описания[.!]?$/iu

export function cleanPlaceholderValue(value: string, description: string, fixed: string[], legacy = true): string | undefined {
  if (/^[\s—–\-.]*$/.test(value)) {
    fixed.push('empty-field')
    return
  }
  if (!legacy || !LEGACY_MARKER.test(value.trim())) return value
  const rest = value.trim().replace(/(?:\s*[—–-])?\s*из описания[.!]?$/iu, '').trim()
  if (rest && letters(description).includes(letters(rest))) {
    fixed.push('placeholder-stripped')
    return rest
  }
  fixed.push('placeholder-value')
}

function removePlaceholders(document: DocumentJson, description: string, fixed: string[], legacy: boolean): void {
  function clean(object: object, skip: string[] = []): void {
    for (const [key, value] of Object.entries(object)) {
      if (typeof value !== 'string' || skip.includes(key)) continue
      const result = cleanPlaceholderValue(value, description, fixed, legacy)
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
      section.content = (legacy ? section.content.split('\n').map((line) =>
        LEGACY_MARKER.test(line.trim()) ? cleanPlaceholderValue(line, description, fixed) ?? '' : line,
      ).join('\n') : section.content).trim()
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
