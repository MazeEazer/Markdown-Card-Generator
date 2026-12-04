import { namesForeignCurrency, UNGROUNDED_CURRENCY } from './groundContacts.ts'
import { cleanPlaceholderValue } from './cleanDocument.ts'
import { documentSchema, type DocumentJson } from '../schema/document.ts'
import { linkSchema } from '../schema/frontmatter.ts'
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

function jsonIssue(code: 'json-syntax' | 'json-schema' | 'unsupported-currency', message: string): Diagnostic {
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

/** Код в журнале (fixed_codes): поле JSON со значением null или пустой строкой удалено до проверки схемой. */
const JSON_NULL_FIELD = 'json-null-field'
const linkWithoutUrl = linkSchema.omit({ url: true })

/**
 * Убирает из JSON поля со значением null и пустой строкой: так модель пишет «нет данных» («phone": null),
 * а это не ошибка и не выдумка. Обязательное поле после удаления схема всё равно потребует.
 */
export function dropEmptyJsonFields(value: unknown): { value: unknown; removed: number } {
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
  | { ok: true; document: DocumentJson; fixedCodes: string[] }
  | { ok: false; source: string; diagnostics: Diagnostic[]; unsupportedCurrency?: boolean }

export function decodeModelJson(output: string, description: string): Decoded {
  const source = extractDocument(output)
  if (namesForeignCurrency(description)) {
    return { ok: false, source, unsupportedCurrency: true, diagnostics: [jsonIssue('unsupported-currency', 'MD Card поддерживает только цены в рублях')] }
  }

  let json: unknown
  try {
    json = JSON.parse(source)
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    return { ok: false, source, diagnostics: [jsonIssue('json-syntax', `Ответ — не JSON: ${message}`)] }
  }
  const cleaned = dropEmptyJsonFields(json)
  const fixedCodes = Array.from({ length: cleaned.removed }, () => JSON_NULL_FIELD)
  const raw = cleaned.value
  dropLinksWithoutUrl(json, raw, fixedCodes)
  if (raw && typeof raw === 'object' && 'currency' in raw && typeof raw.currency === 'string' && raw.currency !== 'RUB') {
    const currency = raw.currency.trim().toUpperCase()
    if (namesForeignCurrency(description, currency)) {
      return { ok: false, source, unsupportedCurrency: true, diagnostics: [jsonIssue('unsupported-currency', 'MD Card поддерживает только цены в рублях')] }
    }
    if (currency === 'RUB') raw.currency = 'RUB'
    else {
      delete raw.currency
      fixedCodes.push(UNGROUNDED_CURRENCY)
    }
  }

  const parsed = documentSchema.safeParse(raw)
  if (!parsed.success) {
    const diagnostics = parsed.error.issues.map((issue) => jsonIssue('json-schema', `${zodPath(issue.path) || 'документ'}: ${issue.message}`))
    return { ok: false, source, diagnostics }
  }
  const name = cleanPlaceholderValue(parsed.data.name, description, fixedCodes)
  if (!name) {
    return { ok: false, source, diagnostics: [jsonIssue('json-schema', 'name: укажите название из описания')] }
  }
  parsed.data.name = name
  return { ok: true, document: parsed.data, fixedCodes }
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

export function buildJsonRepairRequest(description: string, source: string, diagnostics: Diagnostic[]): string {
  return [
    `Описание бизнеса:\n${description}`,
    `Твой ответ:\n${source}`,
    `Исправь ошибки JSON:\n${diagnostics.slice(0, 15).map(({ message }) => `- ${message}`).join('\n')}`,
    'Верни только JSON-объект по схеме целиком. Сохрани цены, валюту и разрешённые к публикации адреса и контакты. Удали элементы links с пустым URL целиком; не придумывай URL для заполнения схемы.',
  ].join('\n\n')
}
