import type { DocumentNode } from '../dsl/ast'
import { toCardData } from '../dsl/cardData'
import { applyTextChange, frontmatterFieldChange } from '../dsl/textEdit'
import { FENCE_OPEN, parseDocument } from '../dsl/parser'
import type { ParseResult } from '../types/card'

export function parseCardMarkdown(markdown: string): ParseResult & { ast: DocumentNode | null } {
  try {
    const ast = parseDocument(markdown)
    if (ast.frontmatter?.yaml.errors.length || ast.sections.some(({ blocks }) => blocks.some((block) => !block.closeRange ||
      (block.name !== 'code' && block.lines.some((line) => FENCE_OPEN.test(line.text)))))) {
      return { ast, data: null, error: 'Разметка повреждена: проверьте шапку и границы блоков.' }
    }
    return { ast, ...toCardData(ast) }
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Ошибка парсинга Markdown'
    return { ast: null, data: null, error: message }
  }
}

export function setHeaderField(markdown: string, field: 'avatar' | 'accent', value: string): string {
  if (!parseCardMarkdown(markdown).data) return markdown
  return applyTextChange(markdown, frontmatterFieldChange(markdown, field, JSON.stringify(value)))
}
