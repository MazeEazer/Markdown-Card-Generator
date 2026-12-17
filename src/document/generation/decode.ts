/** Разбор ответа GigaChat штатным парсером DSL, проверка схемы документа и общие диагностики. */

import { z } from 'zod'
import { markdown, readDsl, recoverSectionText, serializeDsl } from '../dsl.ts'
import { documentSchema, sectionSchema, type DocumentJson } from '../schema/document.ts'
import { validateDocument, validateSection, type Diagnostic } from '../validate.ts'

export type Decoded =
  | { ok: true; source: string; document: DocumentJson; diagnostics: Diagnostic[] }
  | { ok: false; source: string; diagnostics: Diagnostic[]; raw?: unknown }

/** Превращает код и пояснение в ошибку ответа, когда конкретное поле или раздел ещё неизвестны. */
export function responseIssue(code: string, message: string): Diagnostic {
  return { severity: 'error', code, message }
}

/**
 * Форматирует путь Zod для сообщения об ошибке, например sections[0].title. Числа обозначают
 * индексы, строки — имена полей.
 */
export function zodPath(path: readonly PropertyKey[]): string {
  let result = ''
  for (const key of path) {
    if (typeof key === 'number') result += `[${key}]`
    else result += (result ? '.' : '') + String(key)
  }
  return result
}

/**
 * Преобразует замечания Zod в диагностику генератора с переданным кодом. Путь показывает модели,
 * какое поле исправить при повторе.
 */
export function schemaDiagnostics(
  issues: readonly { path: readonly PropertyKey[]; message: string }[],
  code: string,
): Diagnostic[] {
  return issues.map((issue) => responseIssue(code, `${zodPath(issue.path) || 'документ'}: ${issue.message}`))
}

/**
 * Снимает общую ограду Markdown, если она охватывает весь ответ и закрыта теми же символами.
 * Внутренние ограды с примерами кода остаются частью DSL.
 */
export function unwrapModelDsl(output: string): string {
  const text = output.trim()
  return text.match(/^(`{3,}|~{3,})(?:markdown|md)?[ \t]*\r?\n([\s\S]*?)\r?\n\1$/i)?.[2] ?? text
}

/**
 * Разбирает ответ модели без смысловых исправлений: парсер директив, затем строгая схема Zod.
 * Достаточно одного из двух точных ошибок, чтобы запросить повтор.
 */
export function decodeModelDsl(output: string): Decoded {
  const source = unwrapModelDsl(output)
  const { raw, errors } = readDsl(source)
  const syntax = errors.map((message) => responseIssue('dsl-syntax', message))
  if (errors.length) return { ok: false, source, diagnostics: syntax, raw }
  const parsed = documentSchema.safeParse(raw)
  if (!parsed.success) {
    return { ok: false, source, diagnostics: schemaDiagnostics(parsed.error.issues, 'dsl-schema'), raw }
  }
  return { ok: true, source, document: parsed.data, diagnostics: [] }
}

/**
 * Собирает запрос полного повтора из описания, предыдущего DSL и ошибок. Модель получает и
 * исходные факты, и конкретные места для исправления.
 */
export function buildRepairRequest(description: string, source: string, diagnostics: Diagnostic[]): string {
  return [
    `Описание бизнеса:\n${description}`,
    `Твой ответ:\n${source}`,
    `Исправь ошибки Markdown DSL:\n${diagnostics.slice(0, 15).map(({ message, section }) =>
      `- ${section !== undefined ? `Раздел №${section + 1}: ` : ''}${message}`).join('\n')}`,
    'Верни только документ Markdown DSL целиком. Сохрани цены, валюту и разрешённые к публикации адреса и контакты. ' +
    'Исключи закрытые значения даже из пояснений. Используй синтаксис из системного промпта, без YAML и JSON. Закрывай только открытые директивы. После закрытия последней секции закончи документ без общей ограды. ' +
    'В секции reviews у ::review нет закрывающей строки: ::: ставь один раз после последнего отзыва, не вставляй ::: между отзывами; лишняя вторая ::: после последнего отзыва — ошибка. ' +
    'В cards и accordion внешняя ограда — четыре двоеточия (::::), каждый элемент — три (:::); закрывай внешний блок строкой ::::. Перепиши ошибочные места заново, не копируй их из прошлого ответа.',
  ].join('\n\n')
}

const recoverableHeader = documentSchema.omit({ sections: true }).partial({ name: true })
export const partialDocumentSchema = recoverableHeader.extend({ sections: z.array(sectionSchema) })
export type PartialDocument = z.infer<typeof partialDocumentSchema>

/** Отбрасывает повреждённые поля и элементы по структуре исходной схемы. */
function retain(schema: z.core.$ZodType, value: unknown, path: PropertyKey[], losses: Diagnostic[]): unknown {
  const parsed = z.safeParse(schema, value)
  if (parsed.success) return parsed.data
  const shape = schema instanceof z.ZodOptional ? schema.unwrap() : schema
  const local: Diagnostic[] = []
  let candidate: unknown
  if (shape instanceof z.ZodObject && value && typeof value === 'object' && !Array.isArray(value)) {
    candidate = Object.fromEntries(Object.entries(value).flatMap(([key, field]) => {
      const fieldSchema = Object.hasOwn(shape.shape, key) ? shape.shape[key] : undefined
      if (!fieldSchema) {
        local.push(loss([...path, key]))
        return []
      }
      const kept = retain(fieldSchema, field, [...path, key], local)
      return kept === undefined ? [] : [[key, kept]]
    }))
  } else if (shape instanceof z.ZodArray && Array.isArray(value) &&
    // Не сдвигать отдельные ячейки между столбцами таблицы.
    !(path.at(-2) === 'rows' || path.at(-1) === 'headers')) {
    candidate = value.flatMap((item, index) => {
      const kept = retain(shape.element, item, [...path, index], local)
      return kept === undefined ? [] : [kept]
    })
  }
  const recovered = z.safeParse(schema, candidate)
  if (candidate !== undefined && recovered.success) {
    losses.push(...local)
    return recovered.data
  }
  losses.push(loss(path))
}

function loss(path: PropertyKey[]): Diagnostic {
  const field = zodPath(path)
  return { severity: 'warning', code: 'recovery-loss', field, message: `Не восстановлено поле или элемент: ${field}.` }
}

/** Отмечает секции, которые разбор с восстановлением пропустил целиком. */
function droppedSections(source: string, parts: readonly string[], keptCount: number): Diagnostic[] {
  const nodes = markdown.parse(source).children.flatMap((node) =>
    node.type === 'containerDirective' && node.name !== 'header' ? [node] : [])
  const lost: Diagnostic[] = []
  let part = parts.length - keptCount
  for (const [index, node] of nodes.entries()) {
    const raw = source.slice(node.position?.start.offset ?? 0, node.position?.end.offset ?? source.length)
    if (parts[part] === raw) { part++; continue }
    const title = /^:{3,}[\w-]*\s*\[([^\]]*)\]/.exec(raw)?.[1]
    lost.push({
      severity: 'warning', code: 'recovery-loss', field: `sections[${index}]`,
      message: `Не восстановлена секция${title ? ` «${title}»` : ''} (${node.name}).`,
    })
  }
  return lost
}

export function recoverModelDsl(source: string) {
  const { raw: { sections, ...header }, errors, parts } = readDsl(source, true)
  // Явную неподдерживаемую валюту нельзя удалить и тем самым превратить цены в рубли.
  if ('currency' in header && header.currency != null && header.currency !== 'RUB') return
  const diagnostics: Diagnostic[] = errors.map((message) => ({ severity: 'warning', code: 'recovery-syntax', message }))
  diagnostics.push(...droppedSections(source, parts, sections.length))
  const kept = retain(recoverableHeader, header, ['header'], diagnostics)
  const recoveredSections = sections.flatMap((value, index) => {
    const path = ['sections', index]
    const schema = sectionSchema.options.find(({ shape }) => shape.type.value === (value as { type?: string })?.type)
    if (!schema) {
      diagnostics.push(loss(path))
      return []
    }
    const candidate = sectionSchema.safeParse(retain(schema, value, path, diagnostics))
    const fallback = () => {
      const text = recoverSectionText(parts[parts.length - sections.length + index])
      return text ? [text] : []
    }
    if (!candidate.success) return fallback()
    const section = candidate.data
    // Связь ширины строки с шапкой таблицы проверяет доменный валидатор.
    if (section.type === 'table') section.rows = section.rows.filter((row, i) => {
      if (row.length === section.headers.length) return true
      diagnostics.push(loss([...path, 'rows', i]))
      return false
    })
    if ('items' in section) for (let index = section.items.length - 1; index >= 0; index--) {
      const probe = { ...section, items: [section.items[index]] } as typeof section
      if (!validateSection(probe).some(({ code }) => code === 'missing-item-field')) continue
      section.items.splice(index, 1)
      diagnostics.push(loss([...path, 'items', index]))
    }
    if (section.type === 'code' && section.lang && validateSection(section).some(({ severity }) => severity === 'error') && section.code.trim()) {
      delete section.lang
      diagnostics.push(loss([...path, 'lang']))
    }
    if (validateSection(section).some(({ severity, code }) => severity === 'error' || code === 'missing-item-field' &&
      (('items' in section && !section.items.length) || section.type === 'text')) || section.type === 'table' && !section.rows.length) {
      diagnostics.push(loss(path))
      return fallback()
    }
    return [section]
  })
  const partial = partialDocumentSchema.safeParse({ ...(kept as Record<string, unknown> | undefined), sections: recoveredSections })
  if (!partial.success) return
  const value = partial.data
  if (!value.name?.trim()) delete value.name
  const content = recoveredSections.filter(({ type }) => type !== 'contacts').length ||
    value.title?.trim() || value.phone?.trim() || value.address?.trim() || value.city?.trim() ||
    value.links?.length || value.contacts && Object.keys(value.contacts).some((key) => key !== 'primary')
  if (!value.name && !content) return
  const named = documentSchema.safeParse(value)
  if (!named.success) {
    diagnostics.push(loss(['header', 'name']))
    return { partial: value, diagnostics }
  }
  const parsed = readDsl(serializeDsl(named.data))
  if (parsed.errors.length || !documentSchema.safeParse(parsed.raw).success) return
  const domain = validateDocument(named.data)
  if (domain.some(({ severity }) => severity === 'error')) return
  return { document: named.data, diagnostics: [...diagnostics, ...domain] }
}
