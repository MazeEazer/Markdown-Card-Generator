// Воспроизводит сохранённые ответы экспериментов в тестах.
import { checkMarkdown, countDiagnostics, processResponse } from '../generate.ts'
import { removeUngroundedPhrases } from '../groundPhrases.ts'
import { validate } from '../validate.ts'

export function extractHistoricalMarkdown(output: string): string {
  let text = output.trim()
  const fenced = text.match(/```[a-zA-Z]*[ \t]*\r?\n([\s\S]*?)\r?\n?```/)
  if (fenced) text = fenced[1].trim()
  if (!text.startsWith('---')) {
    const header = text.search(/^---[ \t]*$/m)
    if (header > 0) text = text.slice(header)
  }
  return text.endsWith('\n') ? text : text + '\n'
}

export function replayHistoricalResponse(output: string, mode: 'markdown' | 'json', description: string) {
  if (mode === 'json') return processResponse(output, description).autofix
  const { autofix } = checkMarkdown(output, extractHistoricalMarkdown(output), description)
  const cleaned = removeUngroundedPhrases(autofix.output, description)
  if (!cleaned.removed.length) return autofix
  const diagnostics = validate(cleaned.text)
  return {
    output: cleaned.text,
    diagnostics,
    counts: countDiagnostics(diagnostics),
    fixedCodes: [...autofix.fixedCodes, ...cleaned.removed],
  }
}
