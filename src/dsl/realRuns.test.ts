import { describe, expect, it } from 'vitest'
import { ALL_REAL_RUNS } from './__fixtures__/allRuns.ts'
import { extractHistoricalMarkdown } from './__fixtures__/historicalResponses.ts'
import { applyFix } from './fix.ts'
import { processResponse } from './generate.ts'
import { parseDocument } from './parser.ts'
import { PLACEHOLDER_MARKER } from './placeholders.ts'
import { validate } from './validate.ts'

describe('архив этапа 5', () => {
  const json = ALL_REAL_RUNS.filter((run) => run.mode === 'json')
  const markdown = ALL_REAL_RUNS.filter((run) => run.mode === 'markdown')

  it.each(json.map((run) => [run.name, run] as const))('JSON %s проходит текущий конвейер', (_name, run) => {
    const result = processResponse(run.output, run.description)
    expect(result.autofix?.counts.errors).toBe(0)
    expect(result.autofix?.output).not.toContain(PLACEHOLDER_MARKER)
  })

  it('архив Markdown остаётся читаемым DSL, ручная правка незакрытой шапки остаётся доступной', () => {
    let repaired = 0
    for (const run of markdown) {
      let text = extractHistoricalMarkdown(run.output)
      const diagnostic = validate(text).find((item) => item.code === 'unclosed-frontmatter' && item.fix)
      if (diagnostic) {
        text = applyFix(text, diagnostic)
        repaired++
      }
      expect(parseDocument(text).frontmatter, run.name).not.toBeNull()
    }
    expect(repaired).toBeGreaterThan(0)
  })
})
