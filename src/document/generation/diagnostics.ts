import type { Diagnostic } from '../validate.ts'

/** Ошибка ответа модели до привязки к конкретному полю. */
export function responseIssue(code: string, message: string): Diagnostic {
  return { severity: 'error', code, message }
}

export function zodPath(path: readonly PropertyKey[]): string {
  let result = ''
  for (const key of path) {
    if (typeof key === 'number') result += `[${key}]`
    else result += (result ? '.' : '') + String(key)
  }
  return result
}

/** Ошибки Zod в том же виде, в каком их показывает декодер. */
export function schemaDiagnostics(
  issues: readonly { path: readonly PropertyKey[]; message: string }[],
  code: string,
): Diagnostic[] {
  return issues.map((issue) => responseIssue(code, `${zodPath(issue.path) || 'документ'}: ${issue.message}`))
}
