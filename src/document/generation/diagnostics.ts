/** Общий формат ошибок для декодера и точечного ремонта. Эти сообщения попадают в запрос повтора и журнал. */

import type { Diagnostic } from '../validate.ts'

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
