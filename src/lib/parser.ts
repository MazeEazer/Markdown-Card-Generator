import type { DocumentNode } from '../dsl/ast'
import { toCardData } from '../dsl/cardData'
import { parseDocument } from '../dsl/parser'
import type { ParseResult } from '../types/card'

export function parseCardMarkdown(markdown: string): ParseResult & { ast: DocumentNode | null } {
  try {
    const ast = parseDocument(markdown)
    return { ast, ...toCardData(ast) }
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Ошибка парсинга Markdown'
    return { ast: null, data: null, error: message }
  }
}
