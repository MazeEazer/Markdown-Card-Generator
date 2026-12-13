/** Локальное исправление ответа, который не прошёл первый разбор. Декодер повторно проверяет полученный DSL. */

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
  let changed = 0
  /**
   * Обходит значения YAML, сохраняя вложенность массивов и полей, и считает числовые и
   * логические значения, переведённые в строки.
   */
  function visit(node: unknown): unknown {
    if (Array.isArray(node)) return node.map(visit)
    if (node && typeof node === 'object') {
      return Object.fromEntries(Object.entries(node).map(([key, item]) => [key, visit(item)]))
    }
    if (typeof node !== 'number' && typeof node !== 'boolean') return node
    changed++
    return String(node)
  }
  return { value: visit(value), changed }
}

/**
 * Пробует исправить известные ошибки записи в шапке и секциях исходного DSL. Возвращает
 * изменённый текст и коды правок для журнала либо null, если правок нет.
 */
export function normalizeModelDsl(source: string): { source: string; codes: string[] } | null {
  const header = normalizeHeader(source)
  const sections = normalizeSections(header?.source ?? source)
  if (!header && !sections) return null
  return { source: sections?.source ?? header!.source, codes: [...new Set([...(header?.codes ?? []), ...(sections?.codes ?? [])])] }
}

/**
 * Исправляет шапку с известными границами и разбираемым YAML. Возвращает DSL с новой шапкой и
 * кодами правок, сохраняя исходный текст остальных секций.
 */
function normalizeHeader(source: string): { source: string; codes: string[] } | null {
  // 1. Находим первую директиву и обе её границы, чтобы правка касалась только тела header.
  const header = markdown.parse(source).children[0]
  if (header?.type !== 'containerDirective' || header.name !== 'header') return null
  const start = header.position!.start.offset!
  const end = header.position!.end.offset!
  const chunk = source.slice(start, end)
  const opening = /^(:{3,})header[ \t]*\r?\n/.exec(chunk)
  const closing = opening && new RegExp(`\\r?\\n${opening[1]}:*[ \t]*$`).exec(chunk)
  if (!opening || !closing) return null
  const body = chunk.slice(opening[0].length, closing.index)
  // 2. Заключаем в кавычки отдельное значение вроде @studio перед разбором YAML, затем приводим
  // скаляры к строкам.
  const quoted = body.replace(/^([ \t]*[A-Za-z][\w-]*:[ \t]*)(@[^\s#]+)[ \t]*$/gm,
    (_, key: string, value: string) => key + JSON.stringify(value))
  const value = yamlValue(quoted)
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null

  const { value: converted, changed } = coerceTextScalars(value)
  const data = object(converted)
  const codes: string[] = []
  if (quoted !== body) codes.push('header-quote-at')
  if (changed) codes.push('header-text-scalars')
  const contacts = object(data.contacts)
  // 3. Переносим телефон на верхний уровень лишь при отсутствии конфликта и убираем неизвестные
  // значения перечислений.
  if (contacts.phone != null && (data.phone == null || data.phone === contacts.phone)) {
    data.phone = contacts.phone
    delete contacts.phone
    if (!Object.keys(contacts).length) delete data.contacts
    codes.push('header-phone')
  }
  if (typeof data.theme === 'string' && data.theme !== 'auto' && !THEME_NAMES.some((theme) => theme === data.theme)) {
    delete data.theme
    codes.push('header-theme')
  }
  if (typeof data.business === 'string' && !BUSINESS_NAMES.some((business) => business === data.business)) {
    delete data.business
    codes.push('header-business')
  }
  if (!codes.length) return null
  return {
    source: source.slice(0, start) + opening[0] + stringify(data, { lineWidth: 0 }).trimEnd() +
      '\n' + opening[1] + source.slice(end),
    codes,
  }
}

/**
 * Обходит директивы документа и исправляет распознаваемые сочетания Markdown и YAML. Возвращает
 * DSL и коды замен для повторного разбора либо null.
 */
function normalizeSections(source: string): { source: string; codes: string[] } | null {
  const nodes = markdown.parse(source).children
  const last = nodes.at(-1)
  let current = source
  const codes: string[] = []

  // 1. Смещения узлов относятся к исходному тексту, поэтому заменяем блоки с конца.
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
    // Закрываем только последнюю директиву без признаков вложенного блока. В text учитываем код
    // и HTML, где ограда может быть частью примера.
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

    // 2. Несколько таблиц могут представлять один список услуг или отдельные таблицы. Пояснение
    // после таблицы переносим в text.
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

    // 3. Совмещаем подпись директивы с YAML только при узнаваемой структуре тела и согласованных
    // заголовках.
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

    // 4. Подставляем подготовленную замену либо дописываем однозначно пропущенную конечную
    // ограду.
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

/**
 * Собирает из типа, подписи директивы и тела YAML секцию по схеме Zod. При конфликте заголовков
 * или ошибке схемы возвращает null.
 */
function parseYamlSection(name: string, label: string, body: string): SectionJson | null {
  const value = yamlValue(body)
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

/**
 * Извлекает исходный Markdown по координатам узла, чтобы при переносе фрагмента сохранить
 * авторское форматирование.
 */
function part(source: string, node: Node): string {
  const start = node.position?.start.offset
  const end = node.position?.end.offset
  return start === undefined || end === undefined ? '' : source.slice(start, end)
}

/**
 * Возвращает значение разобранного YAML либо undefined при ошибке, предупреждении или
 * запрещённой ссылке на якорь. Это ограничивает допустимые автоматические исправления.
 */
export function yamlValue(body: string): unknown {
  const parsed = parseDocument(body)
  if (parsed.errors.length || parsed.warnings.length) return undefined
  try {
    return parsed.toJS({ maxAliasCount: 0 })
  } catch {
    return undefined
  }
}

/**
 * Возвращает поля объекта или пустой словарь для другой формы YAML, чтобы проверка вложенных
 * полей была безопасной.
 */
function object(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {}
}
