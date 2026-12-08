import type { z } from 'zod'
import { stringify } from 'yaml'
import { markdown, readDsl } from '../dsl.ts'
import { parseHoursLine } from '../domain/hours.ts'
import { parseRussianPhone } from '../domain/phone.ts'
import { isValidPrice, normalizePrice } from '../domain/price.ts'
import { namesForeignCurrency, UNGROUNDED_CURRENCY } from './groundContacts.ts'
import { cleanPlaceholderValue } from './cleanDocument.ts'
import { BLOCKS } from '../schema/blocks.ts'
import { documentSchema, sectionSchema, type DocumentJson } from '../schema/document.ts'
import { linkSchema } from '../schema/header.ts'
import type { Diagnostic } from '../validate.ts'

/** Ответ без обёртки: убирает ```…``` вокруг и пояснения до документа. */
export function extractDocument(output: string): string {
  let text = output.trim()
  const fenced = text.match(/```[a-zA-Z]*[ \t]*\r?\n([\s\S]*?)\r?\n?```/)
  if (fenced) text = fenced[1].trim()

  if (text.startsWith('[')) return text
  const start = text.indexOf('{')
  const end = text.lastIndexOf('}')
  return start >= 0 && end > start ? text.slice(start, end + 1) : text
}

function responseIssue(code: string, message: string): Diagnostic {
  return { severity: 'error', code, message }
}

function zodPath(path: readonly PropertyKey[]): string {
  let result = ''
  for (const key of path) {
    if (typeof key === 'number') result += `[${key}]`
    else result += (result ? '.' : '') + String(key)
  }
  return result
}

const JSON_NULL_FIELD = 'json-null-field'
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
  | { ok: true; document: DocumentJson; fixedCodes: string[]; raw: unknown; diagnostics: Diagnostic[]; decodedText?: string[] }
  | { ok: false; source: string; diagnostics: Diagnostic[]; unsupportedCurrency?: boolean; raw?: unknown }

export function decodeModelJson(output: string, description: string): Decoded {
  const source = extractDocument(output)
  if (namesForeignCurrency(description)) {
    return { ok: false, source, unsupportedCurrency: true, diagnostics: [responseIssue('unsupported-currency', 'MD Card поддерживает только цены в рублях')] }
  }

  let json: unknown
  try {
    json = JSON.parse(source)
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    return { ok: false, source, diagnostics: [responseIssue('json-syntax', `Ответ — не JSON: ${message}`)] }
  }
  return decodeFields(json, source, description, 'json', [])
}

export function decodeModelDsl(output: string, description: string, finishReason?: string): Decoded {
  const text = output.trim()
  // Некоторые ответы модели оборачивают весь сайт в Markdown-ограду.
  const source = text.match(/^(`{3,}|~{3,})(?:markdown|md)?[ \t]*\r?\n([\s\S]*?)\r?\n\1$/i)?.[2] ?? text
  if (namesForeignCurrency(description)) {
    return { ok: false, source, unsupportedCurrency: true, diagnostics: [responseIssue('unsupported-currency', 'MD Card поддерживает только цены в рублях')] }
  }
  const { raw, errors } = readDsl(source)
  const diagnostics = errors.map((message) => responseIssue('dsl-syntax', message))
  const original = decodeFields(raw, source, description, 'dsl', diagnostics)
  if (original.ok || !errors.length || finishReason === 'length') return original

  const repaired = repairModelDsl(source)
  if (!repaired) return original
  const candidate = readDsl(repaired.source)
  if (candidate.errors.length) return original
  const checked = decodeFields(candidate.raw, repaired.source, description, 'dsl', [])
  if (!checked.ok) {
    // Для запроса исправления остаётся исходная диагностика. Восстановление
    // получает уже разобранные секции и проверяет каждое поле как обычно.
    return { ...original, raw: checked.raw }
  }
  return { ...checked, diagnostics: [...diagnostics, ...checked.diagnostics], fixedCodes: [...repaired.codes, ...checked.fixedCodes] }
}

function repairModelDsl(source: string) {
  const nodes = markdown.parse(source).children
  const last = nodes.at(-1)
  const codes: string[] = []
  // Смещения дерева относятся к исходному ответу. Меняем блоки с конца.
  for (const node of [...nodes].reverse()) {
    if (node.type !== 'containerDirective') continue
    const start = node.position?.start.offset
    const end = node.position?.end.offset
    if (start === undefined || end === undefined) continue
    const chunk = source.slice(start, end)
    const opening = /^(:{3,})[a-z][\w-]*[^\r\n]*\r?\n/.exec(chunk)
    if (!opening) continue
    const fence = opening[1]
    const payload = chunk.slice(opening[0].length)
    const closing = new RegExp(`(?:^|\\r?\\n)${fence}:*[ \\t]*$`).exec(payload)
    let body = closing ? payload.slice(0, closing.index) : payload
    const closeLast = !closing && node === last && end === source.length && node.name !== 'header' &&
      !/^ {0,3}:{3,}[a-z]/im.test(body) &&
      (node.name !== 'text' || node.children.every(({ type }) => type !== 'code' && type !== 'html'))
    if (!closing && !closeLast) continue

    let prefix = opening[0]
    const label = node.children[0]
    if (!Object.keys(node.attributes ?? {}).length && label?.type === 'paragraph' && label.data?.directiveLabel &&
      label.children.length === 1 && label.children[0].type === 'text') {
      const title = label.children[0].value
      const children = node.children.slice(1)
      const fields = sectionSchema.options.find(({ shape }) => shape.type.value === node.name)?.shape
      const firstField = /^\s*([a-zA-Z]\w*):/u.exec(body)?.[1]
      const yamlMapping = node.name !== 'text' && fields && firstField && firstField !== 'type' && Object.hasOwn(fields, firstField)
      const yamlItems = fields && Object.hasOwn(fields, 'items') && /^\s*-[ \t]/u.test(body)

      if (['services', 'table'].includes(node.name) && children.length > 1 &&
        children.every((child) => child.type === 'table')) {
        const part = (child: typeof children[number]) =>
          source.slice(child.position?.start.offset, child.position?.end.offset)
        const blocks = children.map((child) => opening[0] + part(child) + '\n' + fence)
        if (node.name === 'table') {
          source = source.slice(0, start) + blocks.join('\n\n') + source.slice(end)
          codes.push('dsl-separate-tables')
          continue
        }
        // Каждая таблица проверяется по своим столбцам до объединения строк.
        const parsed = readDsl(':::header\n# Сайт\n:::\n\n' + blocks.join('\n\n'))
        if (!parsed.errors.length && parsed.raw.sections.length === blocks.length) {
          const items = parsed.raw.sections.flatMap((section) => object(section).items)
          prefix = `${fence}${node.name}\n`
          body = stringify({ title, items }, { lineWidth: 0 }).trimEnd()
          codes.push('dsl-merge-service-tables')
        }
      } else if (yamlMapping || yamlItems) {
        prefix = `${fence}${node.name}\n${stringify({ title }, { lineWidth: 0 })}`
        if (yamlItems) {
          body = 'items:\n' + body.split(/\r?\n/).map((line) => '  ' + line).join('\n')
        }
        codes.push('dsl-yaml-label')
      }
    }
    if (closeLast) codes.push('dsl-close-last')
    if (closeLast || prefix !== opening[0]) {
      source = source.slice(0, start) + prefix + body + '\n' + (closing ? closing[0].trimStart() : fence) + source.slice(end)
    }
  }
  return codes.length ? { source, codes: [...new Set(codes)] } : null
}

function decodeFields(json: unknown, source: string, description: string, format: 'json' | 'dsl', syntax: Diagnostic[]): Decoded {
  const cleaned = dropEmptyFields(json)
  const fixedCodes: string[] = Array.from({ length: cleaned.removed }, () => format === 'dsl' ? 'empty-dsl-field' : JSON_NULL_FIELD)
  const raw = cleaned.value
  dropLinksWithoutUrl(json, raw, fixedCodes)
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

  const root = object(raw)
  let accent = root.accent
  if (format === 'dsl' && typeof accent === 'string') {
    const name = accent.trim().toLowerCase()
    if (Object.hasOwn(cssColors, name)) {
      accent = cssColors[name]
      fixedCodes.push('dsl-accent-color')
    }
  }
  const decodedText: string[] = []
  const sections = Array.isArray(root.sections) ? root.sections.flatMap((candidate) => {
    const section = object(candidate)
    if (section.type !== 'amenities' || !Array.isArray(section.items)) return [candidate]
    const items = section.items.filter((item) => {
      const { key, text } = object(item)
      if (typeof key !== 'string' || BLOCKS.amenities.item.shape.key.safeParse(key).success) return true
      fixedCodes.push('unknown-amenity-key')
      if (typeof text === 'string') decodedText.push(text)
      return false
    })
    if (items.length === section.items.length) return [candidate]
    return items.length ? [{ ...section, items }] : []
  }) : undefined
  const repaired = fixedCodes.includes('unknown-amenity-key') || accent !== root.accent
  const parsed = documentSchema.safeParse(repaired ? { ...root, sections, accent } : raw)
  const original = repaired ? documentSchema.safeParse(raw) : parsed
  const diagnostics = [...syntax, ...(original.success ? [] : original.error.issues.map((issue) =>
    responseIssue(`${format}-schema`, `${zodPath(issue.path) || 'документ'}: ${issue.message}`)))]
  if (!parsed.success || syntax.length) {
    return { ok: false, source, diagnostics, raw }
  }
  const name = cleanPlaceholderValue(parsed.data.name, description, fixedCodes, format === 'json')
  if (!name) {
    return { ok: false, source, diagnostics: [...diagnostics, responseIssue(`${format}-schema`, 'name: укажите название из описания')], raw }
  }
  parsed.data.name = name
  return { ok: true, document: parsed.data, fixedCodes, raw, diagnostics, decodedText }
}

function object(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {}
}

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

export function recoverDocument(input: unknown, description: string, legacy = true): DocumentJson | null {
  const raw = object(input)
  if (!Object.keys(raw).length) return null
  // Публикация номера однозначна, только если всё описание явно помечает этот номер для сайта.
  const publicPhone = description.trim().match(/^(?:публичный телефон|телефон для сайта)\s*:\s*([+\d][\d ().-]*)$/iu)?.[1]
  const contactLike = /@|https?:\/\/|\+?\d[\d ().-]{6,}\d|(?<!\p{L})(?:ул\.|улиц|адрес|телефон|почта|telegram|телеграм|whatsapp|личн|конфиденц|приват|домашн)/iu
  const restricted = Boolean(raw.phone || raw.contacts || raw.links || raw.address || raw.avatar ||
    contactLike.test(description) || contactLike.test(JSON.stringify(raw)))
  const { sections: _, contacts: __, links: ___, address: ____, avatar: _____, phone: ______, ...headerShape } = documentSchema.shape
  const header = validFields(raw, headerShape)
  const name = !restricted && typeof header.name === 'string' ? cleanPlaceholderValue(header.name, description, [], legacy) : undefined
  if (restricted) {
    delete header.title
    delete header.city
    const phone = publicPhone && parseRussianPhone(publicPhone)
    if (phone) header.phone = phone.display
  }
  const sections: DocumentJson['sections'] = []
  const sourceLines = description.split(/[.!?;\n]+/u).map((line) => line.trim()).filter(Boolean)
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
  if (restricted && !header.phone && !sections.length) return null
  const parsed = documentSchema.safeParse({ ...header, name: name ?? DRAFT_NAME, sections })
  return parsed.success ? parsed.data : null
}

// Удаляем подпись без ссылки только когда в исходном JSON у URL пустое значение.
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

export function buildRepairRequest(description: string, source: string, diagnostics: Diagnostic[], format: 'json' | 'dsl'): string {
  return [
    `Описание бизнеса:\n${description}`,
    `Твой ответ:\n${source}`,
    `Исправь ошибки ${format === 'dsl' ? 'Markdown DSL' : 'JSON'}:\n${diagnostics.slice(0, 15).map(({ message, section }) =>
      `- ${format === 'dsl' && section !== undefined ? `Раздел №${section + 1}: ` : ''}${message}`).join('\n')}`,
    `Верни только ${format === 'dsl' ? 'документ Markdown DSL' : 'JSON-объект по схеме'} целиком. Сохрани цены, валюту и разрешённые к публикации адреса и контакты. Удали элементы links с пустым URL целиком; не придумывай URL для заполнения схемы.`,
    'Удали элементы amenities с неизвестными ключами. Подтверждённые публичные сведения без подходящего ключа сохрани в текстовом разделе.',
    ...(format === 'dsl' ? ['Закрой все директивы. У YAML-блоков заголовок записывается полем title внутри тела, без квадратных скобок в открывающей строке.'] : []),
  ].join('\n\n')
}
