import { isValidPrice } from './domain/price.ts'
import { contrast, MIN_TEXT_CONTRAST, parseAccent, readableAccent } from './domain/color.ts'
import { contactLinks, MAX_LINK, telegramUsernameProblem, USERNAME_CONTACTS, usernameFromLink } from './domain/contactLinks.ts'
import { parseHoursLine } from './domain/hours.ts'
import { mapQuery } from './domain/mapLinks.ts'
import { parseRussianPhone } from './domain/phone.ts'
import { parseRating } from './domain/rating.ts'
import { canonicalAmenityKey } from './schema/amenities.ts'
import { documentSchema, type DocumentJson, type SectionJson } from './schema/document.ts'
import { CONTACT_NAMES } from './schema/header.ts'
export interface Diagnostic {
  severity: 'error' | 'warning'
  code: string
  message: string
  field?: string
  section?: number
}

export function contactProblem(key: string, value: string): Diagnostic | undefined {
  const warning = (code: string, message: string): Diagnostic => ({ severity: 'warning', code, message, field: key })
  if ((key === 'phone' || key === 'whatsapp') && !parseRussianPhone(value) && !/^\+(?!7)[\d\s().-]*\d[\d\s().-]*$/.test(value)) {
    return warning(key === 'phone' ? 'phone-format' : 'whatsapp-not-phone', 'Проверьте номер телефона.')
  }
  if (key === 'max' && !MAX_LINK.test(value)) return warning('max-not-link', 'Укажите ссылку на профиль MAX.')
  if (key === 'telegram') {
    const problem = telegramUsernameProblem(usernameFromLink(key, value) ?? value)
    if (problem) return warning('telegram-username', problem)
  }
  if ((key === 'vk' || key === 'instagram') && !/^[\w.]+$/.test(usernameFromLink(key, value) ?? value)) {
    return warning('invalid-value', 'Проверьте имя пользователя.')
  }
}

export function validateHeader(header: Omit<DocumentJson, 'sections'>): Diagnostic[] {
  const diagnostics: Diagnostic[] = []
  const warning = (code: string, message: string, field: string) => diagnostics.push({ severity: 'warning', code, message, field })
  if (!header.name.trim()) diagnostics.push({ severity: 'error', code: 'missing-name', message: 'Укажите название сайта.', field: 'name' })
  for (const [key, value] of Object.entries({ phone: header.phone, ...header.contacts })) {
    if (!value) continue
    const issue = contactProblem(key, value)
    const phone = key === 'phone' || key === 'whatsapp' ? parseRussianPhone(value) : null
    if (issue) diagnostics.push(issue)
    else if (phone && phone.display !== value) {
      warning('phone-format', 'Проверьте формат записи телефона.', key)
    }
  }
  for (const key of USERNAME_CONTACTS) {
    const value = header.contacts?.[key]
    if (value && usernameFromLink(key, value)) warning('contact-link', 'Укажите имя пользователя.', key)
  }
  const primary = header.contacts?.primary
  if (primary && !(primary === 'phone' ? header.phone : header.contacts?.[primary])) {
    warning('primary-unknown', 'Заполните контакт для главной кнопки.', 'contacts.primary')
  }
  if (!header.phone && !CONTACT_NAMES.some((key) => key !== 'website' && header.contacts?.[key]) &&
    !header.links?.some(({ url }) => /^(tel:|mailto:|https?:\/\/(www\.)?(t\.me|wa\.me|vk\.com|vk\.ru|instagram\.com)\/)/i.test(url))) {
    warning('no-contacts', 'Добавьте телефон или мессенджер для связи с клиентами.', 'contacts')
  }
  if (header.address && !header.city && !header.location) warning('address-without-city', 'Укажите город для поиска адреса.', 'city')
  const accent = parseAccent(header.accent)
  const background = header.theme === 'noir' ? '#14141f' : '#ffffff'
  if (accent !== 'auto' && header.theme && ['minimal', 'glass', 'noir'].includes(header.theme) &&
      contrast(accent, background) < MIN_TEXT_CONTRAST) {
    warning('accent-low-contrast', `Акцентный цвет плохо читается. Попробуйте ${readableAccent(accent, background)}.`, 'accent')
  }
  return diagnostics
}

export function validateSection(section: SectionJson, index?: number, serviceTitles = new Set<string>(), legacyPrices = false): Diagnostic[] {
  const diagnostics: Diagnostic[] = []
  const report = (code: string, message: string, field: string, severity: Diagnostic['severity'] = 'warning') =>
    diagnostics.push({ severity, code, message, field, section: index })
  if ('items' in section && !section.items.length) report('missing-item-field', 'Добавьте хотя бы один элемент.', 'items')
  if (section.type === 'table' && (!section.headers.length || section.rows.some((row) => row.length !== section.headers.length))) {
    report('table-width', 'Проверьте количество ячеек в строках таблицы.', 'rows', 'error')
  }
  if (section.type === 'services') {
    for (const { title, price } of section.items) {
      const key = title.trim().toLowerCase()
      if (!key) report('missing-item-field', 'Укажите название услуги.', 'title')
      else if (serviceTitles.has(key)) report('duplicate-service', `Услуга «${title}» уже есть на сайте.`, 'title')
      serviceTitles.add(key)
      if (legacyPrices && price && !isValidPrice(price)) report('price-not-number', 'Проверьте сумму услуги.', 'price')
    }
  }
  if (section.type === 'reviews') {
    for (const { text, rating } of section.items) {
      if (!text.trim()) report('missing-item-field', 'Укажите текст отзыва.', 'text')
      if (rating && parseRating(rating) === null) report('rating-invalid', 'Укажите оценку от 1 до 5.', 'rating')
    }
  }
  if (section.type === 'cards' || section.type === 'accordion') {
    for (const item of section.items) {
      if (!item.title.trim()) report('missing-item-field', 'Укажите заголовок элемента.', 'title')
      if ('content' in item && !item.content.trim()) report('missing-item-field', 'Укажите ответ.', 'content')
    }
  }
  if (section.type === 'amenities') {
    const keys = new Set<string>()
    for (const { key } of section.items) {
      const canonical = canonicalAmenityKey(key)
      if (keys.has(canonical)) report('amenity-duplicate', 'Это удобство уже есть в разделе.', 'key')
      keys.add(canonical)
    }
  }
  if (section.type === 'hours') {
    if (!section.lines.length) report('hours-empty', 'Добавьте расписание.', 'lines')
    const days = new Set<number>()
    for (const line of section.lines) {
      const result = parseHoursLine(line)
      if (!result.ok) {
        report('hours-syntax', 'Проверьте дни и время работы.', 'lines')
        continue
      }
      const { row } = result
      if (row.open && row.close && row.close <= row.open) {
        report('hours-close-before-open', 'Проверьте интервал работы через полночь.', 'lines')
      }
      if (row.days.some((day) => days.has(day))) report('hours-day-twice', 'День уже указан в другой строке расписания.', 'lines')
      for (const day of row.days) days.add(day)
    }
  }
  if (section.type === 'text' && !section.content.trim()) report('missing-item-field', 'Введите текст.', 'content')
  if (section.type === 'code' && (!section.code.trim() || (section.lang && !/^[\w#+-]+$/.test(section.lang)))) {
    report('invalid-value', 'Проверьте код и название языка.', 'code', 'error')
  }
  return diagnostics
}

export function validateDocument(document: DocumentJson, legacyPrices = false): Diagnostic[] {
  const { sections, ...header } = document
  const diagnostics = validateHeader(header)
  const titles = new Set<string>()
  for (const [index, section] of sections.entries()) {
    diagnostics.push(...validateSection(section, index, titles, legacyPrices))
    if (section.type === 'contacts' && !contactLinks(header).length && !header.address) {
      diagnostics.push({ severity: 'warning', code: 'contacts-block-empty', message: 'Добавьте контакты или адрес в шапку.', section: index })
    }
    if (section.type === 'map' && !mapQuery(header, section.address)) {
      diagnostics.push({ severity: 'warning', code: 'map-no-address', message: 'Добавьте адрес для карты.', section: index })
    }
  }
  return diagnostics
}

/** Очистка меняет поля ответа модели. Перед сериализацией проверяем итоговые значения. */
export function validateGeneratedStructure(document: DocumentJson): Diagnostic[] {
  const result = documentSchema.safeParse(document)
  if (result.success) return []
  return result.error.issues.map(({ path }) => {
    const [root, index, ...fields] = path
    if (root === 'sections' && typeof index === 'number') {
      return { severity: 'error', code: 'invalid-value', message: 'Проверьте поле раздела.', section: index, field: fields.join('.') }
    }
    return { severity: 'error', code: 'invalid-value', message: 'Проверьте значение поля шапки.', field: path.join('.') }
  })
}
