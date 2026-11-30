import { describe, expect, it } from 'vitest'
import { ALL_REAL_RUNS } from '../fixtures/generation/allRuns.ts'
import { extractHistoricalMarkdown } from '../fixtures/generation/historicalResponses.ts'
import { applyTextChange, fixChange } from '../../src/dsl/textEdit.ts'
import { processResponse } from '../../src/dsl/generate.ts'
import { parseDocument } from '../../src/dsl/parser.ts'
import { validate } from '../../src/dsl/validate.ts'

describe('архив этапа 5', () => {
  const json = ALL_REAL_RUNS.filter((run) => run.mode === 'json')
  const markdown = ALL_REAL_RUNS.filter((run) => run.mode === 'markdown')

  it.each(json.map((run) => [run.name, run] as const))('JSON %s проходит текущий конвейер', (_name, run) => {
    const result = processResponse(run.output, run.description)
    expect(result.autofix?.counts.errors).toBe(0)
    expect(result.autofix?.output).not.toContain('из описания')
  })

  it('архив Markdown остаётся читаемым DSL, ручная правка незакрытой шапки остаётся доступной', () => {
    let repaired = 0
    for (const run of markdown) {
      let text = extractHistoricalMarkdown(run.output)
      const diagnostic = validate(text).find((item) => item.code === 'unclosed-frontmatter' && item.fix)
      if (diagnostic) {
        text = applyTextChange(text, fixChange(diagnostic))
        repaired++
      }
      expect(parseDocument(text).frontmatter, run.name).not.toBeNull()
    }
    expect(repaired).toBeGreaterThan(0)
  })
})
