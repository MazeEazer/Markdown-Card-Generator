import { describe, expect, it } from 'vitest'
import { processResponse } from '../../../src/dsl/generate'
import { parseCardMarkdown } from '../../../src/lib/parser'
import { exportHtml } from '../../../src/lib/exportHtml'
import { resolveTheme } from '../../../src/lib/themeEngine'
import { THEME_NAMES } from '../../../src/dsl/schema/frontmatter'
import fixtures from '../../fixtures/generation/v35.json'

// Четыре синтетических сценария D/v3.1 и рабочий контроль v35.
describe('офлайн-повтор генерации v35', () => {
  it.each(fixtures)('$id сохраняет разметку и правила приватности', ({ id, description, output, markdown }) => {
    const { autofix } = processResponse(output, description)
    expect(autofix?.counts.errors).toBe(0)
    expect(autofix?.output.trim()).toBe(markdown.trim())

    const card = parseCardMarkdown(autofix!.output).data!
    for (const theme of THEME_NAMES) {
      const { html } = exportHtml(card, resolveTheme(card, theme))
      expect(html).toContain(card.name)
      expect(html).not.toMatch(/ул\. (Секретная|Заповедная|Кленовая|Мастерская)/)
      if (id === 'public-only') expect(html).toContain('ул. Ремесленная, 27')
    }
  })
})
