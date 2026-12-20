import { contrast, MIN_TEXT_CONTRAST, parseAccent, readableAccent } from './domain/color.ts'
import { MAX_LINK, telegramUsernameProblem, usernameFromLink } from './domain/contactLinks.ts'
import { parseHoursLine } from './domain/hours.ts'
import { parseRussianPhone } from './domain/phone.ts'
import { parseRating } from './domain/rating.ts'
import { canonicalAmenityKey, isKnownAmenity } from './schema/amenities.ts'
import type { DocumentJson, SectionJson } from './schema/document.ts'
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
  const accent = parseAccent(header.accent)
  const background = header.theme === 'noir' ? '#14141f' : '#ffffff'
  if (accent !== 'auto' && header.theme && ['minimal', 'glass', 'noir'].includes(header.theme) &&
      contrast(accent, background) < MIN_TEXT_CONTRAST) {
    warning('accent-low-contrast', `Акцентный цвет плохо читается. Попробуйте ${readableAccent(accent, background)}.`, 'accent')
  }
  return diagnostics
}

export function validateSection(section: SectionJson, index?: number, serviceTitles = new Set<string>()): Diagnostic[] {
  const diagnostics: Diagnostic[] = []
  const report = (code: string, message: string, field: string, severity: Diagnostic['severity'] = 'warning') =>
    diagnostics.push({ severity, code, message, field, section: index })
  if ('items' in section && !section.items.length) report('missing-item-field', 'Добавьте хотя бы один элемент.', 'items')
  if (section.type === 'table' && (!section.headers.length || section.rows.some((row) => row.length !== section.headers.length))) {
    report('table-width', 'Проверьте количество ячеек в строках таблицы.', 'rows', 'error')
  }
  if (section.type === 'contacts') {
    const { type: _, title: _title, ...channels } = section
    for (const [key, value] of Object.entries(channels)) {
      if (!value) continue
      const issue = contactProblem(key, value)
      const phone = key === 'phone' || key === 'whatsapp' ? parseRussianPhone(value) : null
      if (issue) diagnostics.push({ ...issue, section: index })
      else if (phone && phone.display !== value) report('phone-format', 'Проверьте формат записи телефона.', key)
    }
  }
  if (section.type === 'services') {
    for (const { title } of section.items) {
      const key = title.trim().toLowerCase()
      if (!key) report('missing-item-field', 'Укажите название услуги.', 'title')
      else if (serviceTitles.has(key)) report('duplicate-service', `Услуга «${title}» уже есть на сайте.`, 'title')
      serviceTitles.add(key)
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
      if (/^[a-z][a-z0-9_-]*$/.test(key.trim()) && !isKnownAmenity(key)) {
        report('amenity-unknown', 'Неизвестный машинный ключ удобства. Используйте известный ключ или русское название.', 'key')
      }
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

export function validateDocument(document: DocumentJson): Diagnostic[] {
  const { sections, ...header } = document
  const diagnostics = validateHeader(header)
  const titles = new Set<string>()
  const contacts = sections.findIndex(({ type }) => type === 'contacts')
  for (const [index, section] of sections.entries()) {
    diagnostics.push(...validateSection(section, index, titles))
    if (section.type === 'contacts' && contacts !== index) {
      diagnostics.push({ severity: 'error', code: 'duplicate-contacts', message: 'Оставьте один раздел контактов.', section: index })
    }
  }
  return diagnostics
}
