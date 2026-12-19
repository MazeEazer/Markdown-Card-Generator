/** Разбор ответа GigaChat штатным парсером DSL, проверка схемы документа и общие диагностики. */

import { z } from 'zod'
import { markdown, readDsl, recoverSectionText, serializeDsl } from '../dsl.ts'
import { documentSchema, sectionSchema, type DocumentJson, type SectionJson } from '../schema/document.ts'
import { hasMissingPrimary, validateDocument, validateSection, type Diagnostic } from '../validate.ts'

type Decoded =
  | { ok: true; source: string; document: DocumentJson; diagnostics: Diagnostic[] }
  | { ok: false; source: string; diagnostics: Diagnostic[] }

export function responseIssue(code: string, message: string): Diagnostic {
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

export function decodeModelDsl(output: string): Decoded {
  const source = unwrapModelDsl(output)
  const { raw, errors } = readDsl(source)
  if (errors.length) {
    return { ok: false, source, diagnostics: errors.map((message) => responseIssue('dsl-syntax', message)) }
  }
  const parsed = documentSchema.safeParse(raw)
  if (!parsed.success) {
    return { ok: false, source, diagnostics: schemaDiagnostics(parsed.error.issues, 'dsl-schema') }
  }
  return { ok: true, source, document: parsed.data, diagnostics: [] }
}

export function checkModelDsl(output: string) {
  const decoded = decodeModelDsl(output)
  if (!decoded.ok) return { ...decoded, reason: 'invalid-dsl' } as const
  const document = decoded.document
  document.name = document.name.trim()
  const diagnostics = validateDocument(document).map((issue): Diagnostic =>
    issue.code === 'primary-unknown' ? { ...issue, severity: 'error' } : issue)
  return diagnostics.some(({ severity }) => severity === 'error')
    ? { ok: false, source: decoded.source, diagnostics, reason: 'invalid-document' } as const
    : { ...decoded, diagnostics }
}

export function buildRepairRequest(description: string, source: string, diagnostics: Diagnostic[]): string {
  return [
    `Описание бизнеса:\n${description}`,
    `Твой ответ:\n${source}`,
    `Исправь ошибки Markdown DSL:\n${diagnostics.slice(0, 15).map(({ message, section }) =>
      `- ${section !== undefined ? `Раздел №${section + 1}: ` : ''}${message}`).join('\n')}`,
    'Верни весь документ Markdown DSL. Сохрани публичные факты, цены, назначения контактов и связи проектов с фото. ' +
    'Опусти закрытые и неподтверждённые сведения. Исправь указанные места по образцу промпта. ' +
    'Закрой каждую секцию строкой :::, без общей ограды. У ::card, ::review и ::question нет своей закрывающей строки.',
  ].join('\n\n')
}

const recoverableHeader = documentSchema.omit({ sections: true }).partial({ name: true })
const partialDocumentSchema = recoverableHeader.extend({ sections: z.array(sectionSchema) })

/** Отбрасывает повреждённые поля и элементы по структуре исходной схемы. */
function retain(schema: z.core.$ZodType, value: unknown, path: PropertyKey[], losses: Diagnostic[]): unknown {
  const parsed = z.safeParse(schema, value)
  if (parsed.success) return parsed.data
  const shape = schema instanceof z.ZodOptional ? schema.unwrap() : schema
  const local: Diagnostic[] = []
  let candidate: unknown
  if (shape instanceof z.ZodObject && value && typeof value === 'object' && !Array.isArray(value)) {
    const fields: [string, unknown][] = []
    for (const [key, field] of Object.entries(value)) {
      const fieldSchema = Object.hasOwn(shape.shape, key) ? shape.shape[key] : undefined
      if (!fieldSchema) {
        local.push(loss([...path, key]))
        continue
      }
      const kept = retain(fieldSchema, field, [...path, key], local)
      if (kept !== undefined) fields.push([key, kept])
    }
    candidate = Object.fromEntries(fields)
  } else if (shape instanceof z.ZodArray && Array.isArray(value) &&
    // Не сдвигать отдельные ячейки между столбцами таблицы.
    !(path.at(-2) === 'rows' || path.at(-1) === 'headers')) {
    const items: unknown[] = []
    for (const [index, item] of value.entries()) {
      if (!(index in value)) continue
      const kept = retain(shape.element, item, [...path, index], local)
      if (kept !== undefined) items.push(kept)
    }
    candidate = items
  }
  // Потери дочерних полей имеют смысл, только если удалось оставить весь объект или массив.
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

function recoverSection(value: unknown, source: string, index: number, diagnostics: Diagnostic[]): SectionJson | undefined {
  const path = ['sections', index]
  const schema = sectionSchema.options.find(({ shape }) => shape.type.value === (value as { type?: string })?.type)
  if (!schema) {
    diagnostics.push(loss(path))
    return
  }

  const candidate = sectionSchema.safeParse(retain(schema, value, path, diagnostics))
  if (!candidate.success) return recoverSectionText(source)

  const section = candidate.data
  if (section.type === 'table') section.rows = section.rows.filter((row, i) => {
    if (row.length === section.headers.length) return true
    diagnostics.push(loss([...path, 'rows', i]))
    return false
  })
  if ('items' in section) {
    // Обратный обход сохраняет исходные индексы потерь при удалении элементов.
    for (let item = section.items.length - 1; item >= 0; item--) {
      const probe = { ...section, items: [section.items[item]] } as typeof section
      if (!validateSection(probe).some(({ code }) => code === 'missing-item-field')) continue
      section.items.splice(item, 1)
      diagnostics.push(loss([...path, 'items', item]))
    }
  }
  if (section.type === 'code' && section.lang && validateSection(section).some(({ severity }) => severity === 'error') && section.code.trim()) {
    delete section.lang
    diagnostics.push(loss([...path, 'lang']))
  }

  const missingContent = section.type === 'text' || ('items' in section && !section.items.length)
  const unusable = validateSection(section).some(({ severity, code }) =>
    severity === 'error' || (missingContent && code === 'missing-item-field'))
  if (!unusable && !(section.type === 'table' && !section.rows.length)) return section
  diagnostics.push(loss(path))
  return recoverSectionText(source)
}

export function recoverModelDsl(source: string) {
  if (unsupportedCurrency(source)) return
  const { raw: { sections, ...header }, errors, parts, losses } = readDsl(source, true)
  // Явную неподдерживаемую валюту нельзя удалить и тем самым превратить цены в рубли.
  if ('currency' in header && header.currency != null && header.currency !== 'RUB') return
  const diagnostics: Diagnostic[] = errors.map((message) => ({ severity: 'warning', code: 'recovery-syntax', message }))
  diagnostics.push(...losses.map((item): Diagnostic => ({ severity: 'warning', code: 'recovery-loss', ...item })))
  const kept = retain(recoverableHeader, header, ['header'], diagnostics)
  const recoveredSections: SectionJson[] = []
  const sectionStart = parts.length - sections.length
  for (const [index, value] of sections.entries()) {
    const section = recoverSection(value, parts[sectionStart + index], index, diagnostics)
    if (section) recoveredSections.push(section)
  }
  const partial = partialDocumentSchema.safeParse({ ...(kept as Record<string, unknown> | undefined), sections: recoveredSections })
  if (!partial.success) return
  const value = partial.data
  if (value.contacts && hasMissingPrimary(value)) {
    delete value.contacts.primary
    diagnostics.push(loss(['header', 'contacts', 'primary']))
  }
  if (!value.name?.trim()) delete value.name
  const content = recoveredSections.some((section) => section.type === 'map' ? Boolean(section.address) : section.type !== 'contacts') ||
    value.title?.trim() || value.phone?.trim() || value.address?.trim() || value.city?.trim() ||
    value.links?.length || value.contacts && Object.keys(value.contacts).some((key) => key !== 'primary')
  if (!content) return
  if (!value.name) diagnostics.push({
    severity: 'warning', code: 'default-name', message: 'Название отсутствовало. Использовано «Новый сайт».',
  })
  const named = documentSchema.safeParse({ ...value, name: value.name ?? 'Новый сайт' })
  if (!named.success) return
  const checked = checkModelDsl(serializeDsl(named.data))
  if (!checked.ok) return
  return { document: checked.document, diagnostics: [...diagnostics, ...checked.diagnostics] }
}

function unsupportedCurrency(source: string) {
  const first = markdown.parse(source).children[0]
  return first?.type === 'containerDirective' && first.name === 'header' &&
    first.attributes?.currency != null && first.attributes.currency !== 'RUB'
}

export function recoverSources(sources: { source: string | undefined; index: number }[]) {
  for (const { source, index } of [...sources].reverse()) {
    if (source === undefined) continue
    const candidate = recoverModelDsl(source)
    if (candidate) return { ...candidate, selectedAttempt: index, fixedCodes: ['partial-recovery'] }
  }
}
