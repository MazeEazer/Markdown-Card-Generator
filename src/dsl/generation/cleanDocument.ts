import { findCity } from './cities.ts'
import { contactLinks } from '../domain/contactLinks.ts'
import { groundContacts } from './ground.ts'
import { groundAmenities } from './groundAmenities.ts'
import { groundNumbers } from './groundNumbers.ts'
import { groundPhrases } from './groundPhrases.ts'
import { groundReviews } from './groundReviews.ts'
import { parseRussianPhone } from '../domain/phone.ts'
import { removePlaceholders } from './placeholders.ts'
import type { DocumentJson } from '../schema/document.ts'
import { hidePrivateAddress } from './privateAddress.ts'

/** Zod уже создал отдельный объект. Меняем его на месте до сборки MD Card. */
export function cleanDocument(
  document: DocumentJson,
  description: string,
  fixed: string[],
  checkPhrases = true,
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
  groundContacts(document, description, fixed)
  const scheduleNotes = groundNumbers(document, description, fixed)
  groundReviews(document, description, fixed)
  groundAmenities(document, description, fixed)

  const city = findCity(description)
  if (city && !document.city) {
    document.city = city
    fixed.push('city-filled')
  }
  if (checkPhrases) groundPhrases(document, description, fixed)

  const mapAllowed = !privateAddress && !/(?:только\s+онлайн|только\s+на\s+выезде|клиент(?:ы|ов)\s+не\s+принима)/iu.test(description)

  const contacts = contactLinks(document)
  const canAddMap = mapAllowed && isMapAddress(document.address)
  if (document.contacts?.primary && !contacts.some(({ kind }) => kind === document.contacts?.primary)) {
    delete document.contacts.primary
  }
  if (!Object.keys(document.contacts ?? {}).length) delete document.contacts

  document.sections = document.sections.filter((section) => {
    let code: string | undefined
    if (section.type === 'map' && (!mapAllowed || !isMapAddress(section.address ?? document.address))) code = 'map-no-address'
    if (section.type === 'contacts' && !contacts.length && !document.address) code = 'contacts-block-empty'
    if (section.type === 'hours' && !section.lines.length) code = 'hours-empty'
    if ('items' in section && !section.items.length) code = 'empty-block'
    if (section.type === 'text' && !section.content.trim()) code = 'empty-block'
    if (code) fixed.push(code)
    return !code
  })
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
}

function isMapAddress(address: string | undefined): boolean {
  if (!address) return false
  return (/\d/u.test(address) && /\p{L}/u.test(address))
    || /^(?:у\s+)?(?:метро|тц|трц|бц|остановка|торговый центр)\s+\S/iu.test(address)
}
