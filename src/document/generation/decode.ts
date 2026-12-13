/** Разбор ответа GigaChat штатным парсером DSL и проверка схемы документа. Смысловые правила задаёт промпт. */

import { readDsl } from '../dsl.ts'
import { responseIssue, schemaDiagnostics } from './diagnostics.ts'
import { documentSchema, type DocumentJson } from '../schema/document.ts'
import type { Diagnostic } from '../validate.ts'

export const DRAFT_NAME = 'Черновик сайта'

export type Decoded =
  | { ok: true; source: string; document: DocumentJson; diagnostics: Diagnostic[] }
  | { ok: false; source: string; diagnostics: Diagnostic[]; raw?: unknown }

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
 * Убирает поля со значением null и пустой строкой. Нужно песочнице, которая читает архивные
 * документы, и не применяется при генерации.
 */
export function dropEmptyFields(value: unknown): { value: unknown; removed: number } {
  let removed = 0
  /**
   * Копирует дерево значений, сохраняя позиции элементов массивов. Счётчик удалённых свойств
   * нужен вызывающему коду.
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
    'Верни только документ Markdown DSL целиком. Сохрани цены, валюту и разрешённые к публикации адреса и контакты.',
  ].join('\n\n')
}
