/** Декодирование ответа GigaChat. Общий парсер DSL и схема документа используются и для полного ответа, и после ремонта. */

import type { z } from 'zod'
import { readDsl } from '../dsl.ts'
import { parseHoursLine } from '../domain/hours.ts'
import { parseRussianPhone } from '../domain/phone.ts'
import { isValidPrice, normalizePrice } from '../domain/price.ts'
import { namesForeignCurrency, UNGROUNDED_CURRENCY } from './groundContacts.ts'
import { cleanPlaceholderValue } from './cleanDocument.ts'
import { responseIssue, schemaDiagnostics } from './diagnostics.ts'
import { normalizeModelDsl } from './normalize.ts'
import { documentSchema, sectionSchema, type DocumentJson } from '../schema/document.ts'
import { linkSchema } from '../schema/header.ts'
import type { Diagnostic } from '../validate.ts'

const linkWithoutUrl = linkSchema.omit({ url: true })
// Именованные цвета CSS 2.1 имеют однозначное представление в sRGB.
const cssColors: Readonly<Record<string, string>> = {
  aqua: '#00ffff', black: '#000000', blue: '#0000ff', fuchsia: '#ff00ff',
  gray: '#808080', green: '#008000', lime: '#00ff00', maroon: '#800000',
  navy: '#000080', olive: '#808000', orange: '#ffa500', purple: '#800080',
  red: '#ff0000', silver: '#c0c0c0', teal: '#008080', white: '#ffffff', yellow: '#ffff00',
}

/**
 * Убирает поля ответа со значением null и пустой строкой: так модель пишет «нет данных» («phone": null),
 * а это не ошибка и не выдумка. Обязательное поле после удаления схема всё равно потребует.
 */
export function dropEmptyFields(value: unknown): { value: unknown; removed: number } {
  let removed = 0
  /**
   * Копирует дерево значений, сохраняя позиции элементов массивов. Счётчик удалённых свойств
   * нужен журналу автоисправлений.
   */
  function walk(node: unknown): unknown {
    if (Array.isArray(node)) return node.map(walk)
    if (!node || typeof node !== 'object') return node

    const entries: [string, unknown][] = []
    for (const [key, value] of Object.entries(node)) {
      if (value === null || (typeof value === 'string' && !value.trim())) {
        removed++
      } else {
        entries.push([key, walk(value)])
      }
    }
    return Object.fromEntries(entries)
  }
  return { value: walk(value), removed }
}

type Decoded =
  | { ok: true; source: string; document: DocumentJson; fixedCodes: string[]; raw: unknown; diagnostics: Diagnostic[] }
  | { ok: false; source: string; diagnostics: Diagnostic[]; unsupportedCurrency?: boolean; raw?: unknown }

/**
 * Снимает общую ограду Markdown, если она охватывает весь ответ и закрыта теми же символами.
 * Внутренние ограды с примерами кода остаются частью DSL.
 */
export function unwrapModelDsl(output: string): string {
  const text = output.trim()
  return text.match(/^(`{3,}|~{3,})(?:markdown|md)?[ \t]*\r?\n([\s\S]*?)\r?\n\1$/i)?.[2] ?? text
}

/**
 * Принимает ответ, описание бизнеса и причину завершения. Возвращает документ или диагностику с
 * доступными полями для ремонта и восстановления.
 */
export function decodeModelDsl(output: string, description: string, finishReason?: string): Decoded {
  // 1. Снимаем внешнее оформление и проверяем, допускает ли валюта описания генерацию сайта.
  const source = unwrapModelDsl(output)
  if (namesForeignCurrency(description)) {
    return { ok: false, source, unsupportedCurrency: true, diagnostics: [responseIssue('unsupported-currency', 'MD Card поддерживает только цены в рублях')] }
  }
  // 2. Разбираем исходный ответ. При обрыве по лимиту токенов пропускаем нормализацию.
  const original = decodeDslSource(source, description)
  if (original.ok || finishReason === 'length') return original

  // 3. Повторяем разбор после локальных исправлений, сохраняя диагностику первой попытки для
  // журнала.
  const normalized = normalizeModelDsl(source)
  if (!normalized) return original
  const checked = decodeDslSource(normalized.source, description)
  if (checked.ok) {
    return {
      ...checked,
      diagnostics: [...original.diagnostics, ...checked.diagnostics],
      fixedCodes: [...normalized.codes, ...checked.fixedCodes],
    }
  }
  // Для запроса исправления оставляем вариант с меньшим числом ошибок.
  // Диагностика исходного текста сюда не подмешивается: после нормализации
  // части ошибок уже нет, и модели нельзя показывать их как актуальные.
  return checked.diagnostics.length < original.diagnostics.length ? checked : { ...original, raw: checked.raw }
}

/**
 * Разбирает текст штатным парсером DSL. Передаёт извлечённые поля и ошибки синтаксиса на общую
 * проверку, чтобы частично прочитанные данные оставались доступны.
 */
function decodeDslSource(source: string, description: string): Decoded {
  const { raw, errors } = readDsl(source)
  return decodeFields(raw, source, description, errors.map((message) => responseIssue('dsl-syntax', message)))
}

/**
 * Проверяет поля парсера по схеме и возвращает документ или ошибки. Отдельно сохраняет ошибки до
 * исправления цвета для журнала.
 */
function decodeFields(fields: unknown, source: string, description: string, syntax: Diagnostic[]): Decoded {
  // 1. Убираем пустые поля и различаем лишнюю валюту в ответе и валюту, прямо заданную
  // пользователем.
  const cleaned = dropEmptyFields(fields)
  const fixedCodes: string[] = Array.from({ length: cleaned.removed }, () => 'empty-dsl-field')
  const raw = cleaned.value
  dropLinksWithoutUrl(fields, raw, fixedCodes)
  if (raw && typeof raw === 'object' && 'currency' in raw && typeof raw.currency === 'string' && raw.currency !== 'RUB') {
    const currency = raw.currency.trim().toUpperCase()
    if (namesForeignCurrency(description, currency)) {
      return { ok: false, source, unsupportedCurrency: true, diagnostics: [responseIssue('unsupported-currency', 'MD Card поддерживает только цены в рублях')] }
    }
    if (currency === 'RUB') raw.currency = 'RUB'
    else {
      delete raw.currency
      fixedCodes.push(UNGROUNDED_CURRENCY)
    }
  }

  // 2. Приводим известное название цвета к его точному значению перед проверкой Zod.
  const root = object(raw)
  let accent = root.accent
  if (typeof accent === 'string') {
    const name = accent.trim().toLowerCase()
    if (Object.hasOwn(cssColors, name)) {
      accent = cssColors[name]
      fixedCodes.push('dsl-accent-color')
    }
  }
  const repaired = accent !== root.accent
  const parsed = documentSchema.safeParse(repaired ? { ...root, accent } : raw)
  const original = repaired ? documentSchema.safeParse(raw) : parsed
  const diagnostics = [...syntax, ...(original.success ? [] : schemaDiagnostics(original.error.issues, 'dsl-schema'))]
  if (!parsed.success || syntax.length) {
    return { ok: false, source, diagnostics, raw }
  }
  // 3. Проверяем название отдельно, поскольку формально допустимая строка может состоять из
  // тире.
  const name = cleanPlaceholderValue(parsed.data.name, fixedCodes)
  if (!name) {
    return { ok: false, source, diagnostics: [...diagnostics, responseIssue('dsl-schema', 'name: укажите название из описания')], raw }
  }
  parsed.data.name = name
  return { ok: true, source, document: parsed.data, fixedCodes, raw, diagnostics }
}

/**
 * Возвращает словарь полей либо пустой объект для значения другой формы. Используется при чтении
 * непроверенных данных.
 */
function object(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {}
}

/**
 * Отбирает поля, которые отдельно проходят свои схемы Zod. Это позволяет сохранить корректные
 * значения при ошибке в соседнем поле.
 */
function validFields(value: Record<string, unknown>, shape: Record<string, z.ZodType>) {
  const entries: [string, unknown][] = []
  for (const [key, schema] of Object.entries(shape)) {
    if (!Object.hasOwn(value, key)) continue
    const parsed = schema.safeParse(value[key])
    if (parsed.success) entries.push([key, parsed.data])
  }
  return Object.fromEntries(entries)
}

export const DRAFT_NAME = 'Черновик сайта'

/**
 * Собирает из частично разобранного ответа кандидата для восстановления. Описание ограничивает
 * перенос контактов и текста. Результат проходит схему и затем общую очистку генератора.
 */
export function recoverDocument(input: unknown, description: string): DocumentJson | null {
  // 1. Определяем, могли ли закрытые сведения попасть в произвольные поля повреждённого ответа.
  const raw = object(input)
  if (!Object.keys(raw).length) return null
  // Публикация номера однозначна, только если всё описание явно помечает этот номер для сайта.
  const publicPhone = description.trim().match(/^(?:публичный телефон|телефон для сайта)\s*:\s*([+\d][\d ().-]*)$/iu)?.[1]
  const contactLike = /@|https?:\/\/|\+?\d[\d ().-]{6,}\d|(?<!\p{L})(?:ул\.|улиц|адрес|телефон|почта|telegram|телеграм|whatsapp|личн|конфиденц|приват|домашн)/iu
  const restricted = Boolean(raw.phone || raw.contacts || raw.links || raw.address || raw.avatar ||
    contactLike.test(description) || contactLike.test(JSON.stringify(raw)))
  const { sections: _, contacts: __, links: ___, address: ____, avatar: _____, phone: ______, ...headerShape } = documentSchema.shape
  const header = validFields(raw, headerShape)
  const name = !restricted && typeof header.name === 'string' ? cleanPlaceholderValue(header.name, []) : undefined
  if (restricted) {
    delete header.title
    delete header.city
    const phone = publicPhone && parseRussianPhone(publicPhone)
    if (phone) header.phone = phone.display
  }
  // 2. Собираем секции по отдельности, чтобы ошибка одной секции не лишила сайт остальных.
  const sections: DocumentJson['sections'] = []
  const sourceLines = description.split(/[.!?;\n]+/u).map((line) => line.trim()).filter(Boolean)
  /**
   * Добавляет отдельное предложение из описания как текстовую секцию, если оно проходит
   * ограничения на контакты и инструкции и ещё не было сохранено.
   */
  function keepText(value: unknown) {
    if (typeof value !== 'string') return
    const content = value.trim().replace(/[.!?]$/u, '')
    // Только отдельное дословное предложение без ссылок, номеров и разметки.
    if (/^[\p{L}]+(?:[ ,–-]+[\p{L}]+)+$/u.test(content) &&
        !/сайт|дизайн|оформлен|промпт|инструкц|^(?:хочу|сделай|напиши|укажи|добавь|игнорируй)\s/iu.test(content) &&
        sourceLines.length > 1 &&
        sourceLines.includes(content) && !sections.some((section) => section.type === 'text' && section.content === content)) {
      sections.push({ type: 'text', title: '', content })
    }
  }
  for (const candidate of Array.isArray(raw.sections) ? raw.sections : []) {
    let section = object(candidate)
    if (section.type === 'map' || section.type === 'contacts') continue
    if (restricted && section.type === 'amenities' && Array.isArray(section.items)) {
      section = { type: 'amenities', title: 'Удобства', items: section.items.map((item) => ({ key: object(item).key })) }
    } else if (restricted && section.type === 'hours' && Array.isArray(section.lines)) {
      const { lines } = section
      section = { type: 'hours', title: 'Расписание', lines: lines.filter((line) => typeof line === 'string' && parseHoursLine(line).ok) }
    } else if (restricted) {
      // Свободный текст может повторять закрытые данные. Оставляем независимые услуги с привязкой к исходной фразе.
      if (section.type !== 'services' || !Array.isArray(section.items)) continue
      const items = section.items.flatMap((candidate) => {
        const { title, price } = object(candidate)
        if (typeof title !== 'string' || !/^[\p{L}][\p{L}\d -]*$/u.test(title.trim()) || contactLike.test(title)) return []
        const name = title.trim().toLowerCase()
        const statements = sourceLines.map((line) => line.toLowerCase()).filter((line) => line === name ||
          (line.startsWith(name) && /^[\s:–—-]+(?:\d|от\s+\d|бесплатно|по договор|договорная)/u.test(line.slice(name.length))))
        if (!statements.length) return []
        const amount = typeof price === 'string' ? normalizePrice(price) ?? price.trim().toLowerCase() : undefined
        const confirmedPrice = amount && isValidPrice(amount) && statements.some((line) => {
          const suffix = line.slice(name.length).replace(/^[\s:–—-]+/u, '')
          return (normalizePrice(suffix) ?? suffix) === amount
        })
        return [{ title, ...(confirmedPrice ? { price: amount } : {}) }]
      })
      section = { type: 'services', title: 'Услуги', items }
    }
    if (section.type === 'text' && typeof section.content === 'string' &&
        section.content.includes(description.trim())) continue
    const schema = sectionSchema.options.find((option) => option.shape.type.value === section.type)
    if (!schema) {
      keepText(section.content)
      continue
    }
    // 3. Проверяем поля секции и каждый элемент списка отдельно, затем проверяем секцию целиком.
    const fields = validFields(section, schema.shape)
    if ('items' in schema.shape && Array.isArray(section.items)) {
      const itemSchema = schema.shape.items.element
      fields.items = section.items.flatMap((item) => {
        const values = object(item)
        const parsed = itemSchema.safeParse(validFields(values, itemSchema.shape))
        if (parsed.success) return [parsed.data]
        if (section.type === 'amenities') keepText(values.text)
        return []
      })
    }
    const parsed = schema.safeParse({ title: '', ...fields })
    if (parsed.success && (!('items' in parsed.data) || parsed.data.items.length)) sections.push(parsed.data)
  }
  // 4. Проверяем собранный документ по общей схеме перед передачей генератору.
  if (restricted && !header.phone && !sections.length) return null
  const parsed = documentSchema.safeParse({ ...header, name: name ?? DRAFT_NAME, sections })
  return parsed.success ? parsed.data : null
}

/**
 * Сопоставляет ссылки до и после очистки. Убирает подпись, у которой модель явно оставила пустой
 * URL, и сохраняет прочие ошибки для проверки схемой.
 */
function dropLinksWithoutUrl(original: unknown, cleaned: unknown, fixedCodes: string[]): void {
  if (!original || typeof original !== 'object' || !('links' in original) || !Array.isArray(original.links)) return
  if (!cleaned || typeof cleaned !== 'object' || !('links' in cleaned) || !Array.isArray(cleaned.links)) return

  const links: unknown[] = []
  for (const [index, link] of cleaned.links.entries()) {
    const item: unknown = original.links[index]
    const url = item && typeof item === 'object' && 'url' in item ? item.url : undefined
    const emptyUrl = url === null || (typeof url === 'string' && !url.trim())
    if (emptyUrl && linkWithoutUrl.safeParse(link).success) fixedCodes.push('empty-link')
    else links.push(link)
  }
  cleaned.links = links
}

/**
 * Собирает запрос полного повтора из описания, предыдущего DSL и первых 15 ошибок. Модель
 * получает и исходные факты, и конкретные места для исправления.
 */
export function buildRepairRequest(description: string, source: string, diagnostics: Diagnostic[]): string {
  return [
    `Описание бизнеса:\n${description}`,
    `Твой ответ:\n${source}`,
    `Исправь ошибки Markdown DSL:\n${diagnostics.slice(0, 15).map(({ message, section }) =>
      `- ${section !== undefined ? `Раздел №${section + 1}: ` : ''}${message}`).join('\n')}`,
    `Верни только документ Markdown DSL целиком. Сохрани цены, валюту и разрешённые к публикации адреса и контакты. Удали элементы links с пустым URL целиком; не придумывай URL для заполнения схемы.`,
    'Для удобств используй известный ключ, если он подходит по смыслу. Подтверждённое удобство без подходящего ключа назови по-русски словами из описания; не подбирай приблизительный ключ.',
    'Закрой все директивы. У YAML-блоков заголовок записывается полем title внутри тела, без квадратных скобок в открывающей строке.',
  ].join('\n\n')
}
