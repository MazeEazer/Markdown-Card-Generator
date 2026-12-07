import { contactLinks } from '../domain/contactLinks.ts'
import { findCity, groundContacts, letters } from './groundContacts.ts'
import { groundAmenities, groundNumbers, groundPhrases, groundReviews } from './groundFacts.ts'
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
): void {
  const privateAddress = hidePrivateAddress(document, description, fixed)
  removePlaceholders(document, description, fixed)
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
}

function isMapAddress(address: string | undefined): boolean {
  if (!address) return false
  return (/\d/u.test(address) && /\p{L}/u.test(address))
    || /^(?:у\s+)?(?:метро|тц|трц|бц|остановка|торговый центр)\s+\S/iu.test(address)
}

const LEGACY_MARKER = /(?:^|\s|[—–-])из описания[.!]?$/iu

export function cleanPlaceholderValue(value: string, description: string, fixed: string[]): string | undefined {
  if (/^[\s—–\-.]*$/.test(value)) {
    fixed.push('empty-field')
    return
  }
  if (!LEGACY_MARKER.test(value.trim())) return value
  const rest = value.trim().replace(/(?:\s*[—–-])?\s*из описания[.!]?$/iu, '').trim()
  if (rest && letters(description).includes(letters(rest))) {
    fixed.push('placeholder-stripped')
    return rest
  }
  fixed.push('placeholder-value')
}

function removePlaceholders(document: DocumentJson, description: string, fixed: string[]): void {
  function clean(object: object, skip: string[] = []): void {
    for (const [key, value] of Object.entries(object)) {
      if (typeof value !== 'string' || skip.includes(key)) continue
      const result = cleanPlaceholderValue(value, description, fixed)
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
      section.content = section.content.split('\n').map((line) =>
        LEGACY_MARKER.test(line.trim()) ? cleanPlaceholderValue(line, description, fixed) ?? '' : line,
      ).join('\n').trim()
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
