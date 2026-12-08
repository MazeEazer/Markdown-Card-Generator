import { parseDocument, stringify } from 'yaml'
import { markdown, readDsl, serializeSection } from '../dsl.ts'
import { sectionSchema, type SectionJson } from '../schema/document.ts'
import { BUSINESS_NAMES, THEME_NAMES } from '../schema/header.ts'

type Node = ReturnType<typeof markdown.parse>['children'][number]

/**
 * Все листовые значения схемы — строки. YAML без кавычек превращает телефон,
 * цену и оценку в числа, поэтому однозначно приводим их к тексту.
 */
export function coerceTextScalars(value: unknown): { value: unknown; changed: number } {
  if (Array.isArray(value)) {
    let changed = 0
    const items = value.map((item) => {
      const result = coerceTextScalars(item)
      changed += result.changed
      return result.value
    })
    return { value: items, changed }
  }
  if (value && typeof value === 'object') {
    let changed = 0
    const result: Record<string, unknown> = {}
    for (const [key, item] of Object.entries(value)) {
      const converted = coerceTextScalars(item)
      result[key] = converted.value
      changed += converted.changed
    }
    return { value: result, changed }
  }
  if (typeof value === 'number' || typeof value === 'boolean') {
    return { value: String(value), changed: 1 }
  }
  return { value, changed: 0 }
}

/**
 * Детерминированные правки однозначных форм, которые модель пишет по привычке:
 * contacts.phone, незакавыченный @, числовые строки, [title] рядом с YAML.
 * Функция ничего не придумывает и не удаляет содержательные поля.
 */
export function normalizeModelDsl(source: string): { source: string; codes: string[] } | null {
  const header = normalizeHeader(source)
  let current = header?.source ?? source
  const codes = header ? [...header.codes] : []
  const sections = normalizeSections(current)
  if (sections) {
    current = sections.source
    codes.push(...sections.codes)
  }
  if (!codes.length && current === source) return null
  return { source: current, codes: [...new Set(codes)] }
}

function normalizeHeader(source: string): { source: string; codes: string[] } | null {
  const header = markdown.parse(source).children[0]
  if (header?.type !== 'containerDirective' || header.name !== 'header') return null
  const start = header.position?.start.offset
  const end = header.position?.end.offset
  if (start === undefined || end === undefined) return null

  const chunk = source.slice(start, end)
  const opening = /^(:{3,})header[^\r\n]*\r?\n/.exec(chunk)
  if (!opening) return null
  const fence = opening[1]
  const payload = chunk.slice(opening[0].length)
  const closing = new RegExp(`(?:^|\\r?\\n)${fence}:*[ \\t]*$`).exec(payload)
  if (!closing) return null

  let body = payload.slice(0, closing.index)
  // Шапка в виде "# Название" грамматикой уже поддерживается.
  if (/^ {0,3}#\s/m.test(body) && !/^\s*[A-Za-z][\w-]*:/m.test(body)) return null

  const codes: string[] = []
  const quoted = quoteAtValues(body)
  if (quoted !== body) {
    body = quoted
    codes.push('header-quote-at')
  }

  const parsed = parseDocument(body)
  if (parsed.errors.length) return codes.length ? { source: replaceBlock(source, start, end, opening[0], fence, body), codes } : null
  const value = parsed.toJS({ maxAliasCount: 0 })
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return codes.length ? { source: replaceBlock(source, start, end, opening[0], fence, body), codes } : null
  }

  const data = { ...(value as Record<string, unknown>) }
  let changed = false
  const coerced = coerceTextScalars(data)
  if (coerced.changed) {
    Object.assign(data, coerced.value)
    changed = true
    codes.push('header-text-scalars')
  }

  const contacts = data.contacts
  if (contacts && typeof contacts === 'object' && !Array.isArray(contacts)) {
    const fields = { ...(contacts as Record<string, unknown>) }
    if (fields.phone != null) {
      if (data.phone == null) data.phone = fields.phone
      delete fields.phone
      changed = true
      codes.push('header-phone')
    }
    if (Object.keys(fields).length) data.contacts = fields
    else {
      delete data.contacts
      changed = true
    }
  } else if (typeof contacts === 'string') {
    const scalar = contacts.trim()
    delete data.contacts
    changed = true
    if (/^\+?\d[\d\s().-]{6,}\d$/u.test(scalar)) {
      data.phone = scalar
      codes.push('header-contacts-scalar')
    } else if (/^[^@\s]+@[^@\s]+\.[^@\s]+$/u.test(scalar)) {
      data.contacts = { email: scalar }
      codes.push('header-contacts-scalar')
    } else if (/^https?:\/\//iu.test(scalar)) {
      data.contacts = { website: scalar }
      codes.push('header-contacts-scalar')
    } else if (/^@[\w.]+$/u.test(scalar)) {
      data.contacts = { telegram: scalar.slice(1) }
      codes.push('header-contacts-scalar')
    } else {
      codes.push('header-contacts-dropped')
    }
  }

  if (typeof data.theme === 'string' && data.theme !== 'auto' && !THEME_NAMES.includes(data.theme as never)) {
    delete data.theme
    changed = true
    codes.push('header-theme')
  }
  if (typeof data.business === 'string' && !BUSINESS_NAMES.includes(data.business as never)) {
    delete data.business
    changed = true
    codes.push('header-business')
  }

  if (!changed) return codes.length ? { source: replaceBlock(source, start, end, opening[0], fence, body), codes } : null
  const normalized = stringify(data, { lineWidth: 0 }).trimEnd()
  return { source: replaceBlock(source, start, end, opening[0], fence, normalized), codes }
}

function normalizeSections(source: string): { source: string; codes: string[] } | null {
  const nodes = markdown.parse(source).children
  const last = nodes.at(-1)
  let current = source
  const codes: string[] = []

  // Смещения относятся к исходному тексту, поэтому заменяем блоки с конца.
  for (const node of [...nodes].reverse()) {
    if (node.type !== 'containerDirective' || node.name === 'header') continue
    const start = node.position?.start.offset
    const end = node.position?.end.offset
    if (start === undefined || end === undefined) continue

    const chunk = current.slice(start, end)
    const opening = /^(:{3,})[a-z][\w-]*[^\r\n]*\r?\n/.exec(chunk)
    if (!opening) continue
    const fence = opening[1]
    const payload = chunk.slice(opening[0].length)
    const closing = new RegExp(`(?:^|\\r?\\n)${fence}:*[ \\t]*$`).exec(payload)
    const body = closing ? payload.slice(0, closing.index) : payload
    const closeLast = !closing && node === last && end === source.length &&
      !/^ {0,3}:{3,}[a-z]/im.test(body) &&
      (node.name !== 'text' || node.children.every(({ type }) => type !== 'code' && type !== 'html'))
    if (!closing && !closeLast) continue

    const labelNode = node.children[0]
    const label = labelNode?.type === 'paragraph' && labelNode.data?.directiveLabel &&
      labelNode.children.length === 1 && labelNode.children[0].type === 'text'
      ? labelNode.children[0].value
      : undefined
    const children = label ? node.children.slice(1) : node.children
    let replacement: string | null = null

    if (['services', 'table'].includes(node.name) && children.length > 1 && children[0]?.type === 'table') {
      const table = children[0]
      const rest = children.slice(1)
      if (rest.every((child) => child.type === 'table')) {
        if (node.name === 'table') {
          replacement = children.map((child) => opening[0] + part(source, child) + '\n' + fence).join('\n\n')
          codes.push('dsl-separate-tables')
        } else {
          const blocks = children.map((child) => opening[0] + part(source, child) + '\n' + fence)
          const parsed = readDsl(':::header\n# Сайт\n:::\n\n' + blocks.join('\n\n'))
          if (!parsed.errors.length && parsed.raw.sections.length === blocks.length) {
            const items = parsed.raw.sections.flatMap((section) => object(section).items)
            const section = sectionSchema.safeParse({ type: 'services', title: label ?? 'Услуги', items })
            if (section.success) {
              replacement = serializeSection(section.data)
              codes.push('dsl-merge-service-tables')
            }
          }
        }
      } else if (rest.length) {
        const tableBlock = opening[0] + part(source, table) + '\n' + fence
        const extras = rest.map((child) => serializeSection({
          type: 'text', title: 'Дополнительно', content: part(source, child).trim(),
        }))
        replacement = [tableBlock, ...extras].join('\n\n')
        codes.push('dsl-split-extra')
      }
    }

    if (!replacement && label) {
      const fields = sectionSchema.options.find(({ shape }) => shape.type.value === node.name)?.shape
      const firstField = /^\s*([a-zA-Z]\w*):/u.exec(body)?.[1]
      const yamlMapping = Boolean(fields && firstField && firstField !== 'type' && Object.hasOwn(fields, firstField))
      const yamlItems = Boolean(fields && Object.hasOwn(fields, 'items') && /^\s*-[ \t]/u.test(body))
      if (fields && !['text', 'code', 'map', 'contacts'].includes(node.name) && (yamlMapping || yamlItems)) {
        const section = parseYamlSection(node.name, label, body)
        if (section) {
          replacement = serializeSection(section)
          codes.push('dsl-yaml-label')
        }
      }
    }

    if (replacement) {
      current = current.slice(0, start) + replacement + current.slice(end)
      continue
    }
    if (closeLast) {
      current = current.slice(0, start) + chunk + '\n' + fence + current.slice(end)
      codes.push('dsl-close-last')
    }
  }

  return codes.length ? { source: current, codes: [...new Set(codes)] } : null
}

function parseYamlSection(name: string, label: string, body: string): SectionJson | null {
  const parsed = parseDocument(body)
  if (parsed.errors.length) return null
  const value = parsed.toJS({ maxAliasCount: 0 })
  const fields = sectionSchema.options.find(({ shape }) => shape.type.value === name)?.shape
  if (!fields) return null

  let candidate: Record<string, unknown>
  if (Array.isArray(value)) {
    if (!Object.hasOwn(fields, 'items')) return null
    candidate = { type: name, title: label, items: value }
  } else if (value && typeof value === 'object') {
    candidate = { ...(value as Record<string, unknown>), type: name }
    if (typeof candidate.title !== 'string' || !candidate.title.trim()) candidate.title = label
    // Две разные подписи — не однозначная ошибка записи, а выбор пользователя.
    else if (candidate.title.trim() !== label.trim()) return null
  } else {
    return null
  }

  const coerced = coerceTextScalars(candidate)
  const checked = sectionSchema.safeParse(coerced.value)
  return checked.success ? checked.data : null
}

function part(source: string, node: Node): string {
  const start = node.position?.start.offset
  const end = node.position?.end.offset
  return start === undefined || end === undefined ? '' : source.slice(start, end)
}

function replaceBlock(source: string, start: number, end: number, opening: string, fence: string, body: string): string {
  return source.slice(0, start) + opening + body + '\n' + fence + source.slice(end)
}

function quoteAtValues(body: string): string {
  return body.replace(/^(\s*[A-Za-z][\w-]*:\s*)(@[^\s#]+)\s*$/gm, (_, key: string, value: string) =>
    `${key}${JSON.stringify(value)}`)
}

function object(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {}
}
