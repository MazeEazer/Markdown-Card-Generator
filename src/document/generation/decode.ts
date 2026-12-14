/** Разбор ответа GigaChat штатным парсером DSL, проверка схемы документа и общие диагностики. */

import { readDsl } from '../dsl.ts'
import { documentSchema, type DocumentJson } from '../schema/document.ts'
import type { Diagnostic } from '../validate.ts'

export const DRAFT_NAME = 'Черновик сайта'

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
    'Не добавляй сведения, которые просили не публиковать.',
  ].join('\n\n')
}
