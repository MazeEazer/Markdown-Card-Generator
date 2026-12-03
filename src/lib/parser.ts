import { toCardData } from '../dsl/cardData'
import { parseMarkdown } from '../dsl/parser'
import type { DocumentJson } from '../dsl/schema/document'
import type { ParseResult } from '../types/card'

export function parseCardMarkdown(markdown: string): ParseResult & { document: DocumentJson | null } {
  try {
    const document = parseMarkdown(markdown)
    return { document, data: toCardData(document), error: null }
  } catch (error) {
    return { document: null, data: null, error: error instanceof Error ? error.message : 'Ошибка разбора Markdown.' }
  }
}
