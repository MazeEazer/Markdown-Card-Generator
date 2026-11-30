import { parseAccent } from '../cardData.ts'
import { readableAccent } from '../color.ts'
import { findCity, isCityOnly } from '../cities.ts'
import { contactLinks } from '../contactLinks.ts'
import { USERNAME_CONTACTS, usernameFromLink } from '../contacts.ts'
import { groundContacts } from '../ground.ts'
import { groundAmenities } from '../groundAmenities.ts'
import { groundNumbers } from '../groundNumbers.ts'
import { groundPhrases } from '../groundPhrases.ts'
import { groundReviews } from '../groundReviews.ts'
import { parseRussianPhone } from '../phone.ts'
import { removePlaceholders } from '../placeholders.ts'
import { applyNicheProfile } from '../profiles/apply.ts'
import { accentBackgrounds } from '../rules/accent.ts'
import type { DocumentJson } from '../schema/document.ts'
import type { BusinessName } from '../schema/frontmatter.ts'

/** Zod уже создал отдельный объект. Меняем его на месте до сборки MD Card. */
export function cleanDocument(
  document: DocumentJson,
  description: string,
  business: BusinessName | undefined,
  fixed: string[],
): void {
  removePlaceholders(document, description, fixed)
  if (document.phone) {
    const display = parseRussianPhone(document.phone)?.display
    if (display && display !== document.phone) {
      document.phone = display
      fixed.push('phone-format')
    }
  }
  if (document.contacts) {
    for (const key of USERNAME_CONTACTS) {
      const value = document.contacts[key]
      const username = value && usernameFromLink(key, value)
      if (username && username !== value) {
        document.contacts[key] = username
        fixed.push('contact-link')
      }
    }
    const value = document.contacts.whatsapp
    const display = value && parseRussianPhone(value)?.display
    if (display && display !== value) {
      document.contacts.whatsapp = display
      fixed.push('phone-format')
    }
  }
  const declaredContacts = contactLinks(document)
  if (document.contacts?.primary && declaredContacts.length === 1
      && declaredContacts[0].kind !== document.contacts.primary) {
    document.contacts.primary = declaredContacts[0].kind
    fixed.push('primary-unknown')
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
  if (city && document.title && isCityOnly(document.title, city)) {
    delete document.title
    fixed.push('title-is-city')
  }
  groundPhrases(document, description, fixed)

  const contacts = contactLinks(document)
  if (document.contacts?.primary && !contacts.some(({ kind }) => kind === document.contacts?.primary)) {
    delete document.contacts.primary
  }
  if (!Object.keys(document.contacts ?? {}).length) delete document.contacts

  document.sections = document.sections.filter((section) => {
    let code: string | undefined
    if (section.type === 'map' && !section.address && !document.address) code = 'map-no-address'
    if (section.type === 'contacts' && !contacts.length && !document.address) code = 'contacts-block-empty'
    if (section.type === 'hours' && !section.lines.length) code = 'hours-empty'
    if ('items' in section && !section.items.length) code = 'empty-block'
    if (section.type === 'text' && !section.content.trim()) code = 'empty-block'
    if (code) fixed.push(code)
    return !code
  })
  if (document.address && !document.sections.some(({ type }) => type === 'map')) {
    const contactsIndex = document.sections.findIndex(({ type }) => type === 'contacts')
    const textContactsIndex = document.sections.findIndex(({ title }) => /^контакт/i.test(title))
    const index = contactsIndex >= 0 ? contactsIndex : textContactsIndex
    document.sections.splice(index < 0 ? document.sections.length : index, 0, {
      type: 'map', title: 'Как добраться',
    })
    fixed.push('map-added')
  }

  applyNicheProfile(document, business, description, fixed)
  if (scheduleNotes.length) {
    document.sections.push({
      type: 'text', title: 'Уточнение к расписанию', content: [...new Set(scheduleNotes)].join('\n\n'),
    })
    fixed.push('hours-note')
  }
  const background = document.theme ? accentBackgrounds[document.theme] : undefined
  const accent = parseAccent(document.accent)
  if (background && accent !== 'auto') {
    const adjusted = readableAccent(accent, background.color)
    if (adjusted !== accent) {
      document.accent = adjusted
      fixed.push('accent-low-contrast')
    }
  }
}
