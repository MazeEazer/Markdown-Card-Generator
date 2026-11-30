// Часы работы: каждая строка понятна, пустой блок, пересечение дней и возможный ночной интервал.
import type { BlockNode } from '../ast.ts'
import { formatDays } from '../hours.ts'
import type { Diagnostic } from '../types.ts'

const EXAMPLE = 'например «пн–пт: 10:00–20:00» или «вс: выходной»'

export function checkHours(block: BlockNode): Diagnostic[] {
  const lines = block.hours ?? []
  if (!lines.length) return [{
    ...block.nameRange, severity: 'warning', code: 'hours-empty',
    message: `В блоке часов работы пусто: напишите по строке на дни, ${EXAMPLE}`,
  }]
  const diagnostics: Diagnostic[] = []
  const seen = new Set<number>()
  for (const { line, result } of lines) {
    const lead = line.text.length - line.text.trimStart().length
    const range = { from: line.from + lead, to: line.from + line.text.trimEnd().length }

    if ('problem' in result) {
      const message =
        result.problem === 'days'
          ? `Не понял дни «${result.days}»: пишите пн, вт, ср, чт, пт, сб, вс, диапазон «пн–пт» или «ежедневно»`
          : result.problem === 'time'
            ? `Не понял время «${result.time}»: пишите «10:00–20:00», «выходной» или «круглосуточно»`
            : `Строка часов работы — это дни, двоеточие и время, ${EXAMPLE}`
      diagnostics.push({ ...range, severity: 'warning', code: 'hours-syntax', message })
      continue
    }

    const { row } = result
    if (row.open && row.close && row.close <= row.open) {
      diagnostics.push({
        ...range, severity: 'warning', code: 'hours-close-before-open',
        message: `Закрытие (${row.close}) не позже открытия (${row.open}). Если работаете после полуночи — всё верно, иначе проверьте время`,
      })
    }

    const repeated = row.days.filter((day) => seen.has(day))
    if (repeated.length) {
      diagnostics.push({
        ...range,
        severity: 'warning',
        code: 'hours-day-twice',
        message: `${formatDays(repeated)} — уже есть выше: на сайте будет показано время из этой строки`,
      })
    }
    row.days.forEach((day) => seen.add(day))
  }
  return diagnostics
}
