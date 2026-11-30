// Правки текста для редактора, предпросмотра и тестов.
import { parseFrontmatter } from './frontmatter.ts'
import { lineEnd } from './position.ts'
import type { Diagnostic, Range } from './types.ts'

export interface TextChange extends Range {
  insert: string
}

export function fixChange({ from, to, fix }: Diagnostic): TextChange | null {
  return fix ? { from: fix.from ?? from, to: fix.to ?? to, insert: fix.replace } : null
}

export function frontmatterFieldChange(text: string, key: string, value: string): TextChange {
  const line = `${key}: ${value}`
  const frontmatter = parseFrontmatter(text)

  if (!frontmatter) {
    if (/^---\r?\n/.test(text)) {
      const at = text.indexOf('\n') + 1
      return { from: at, to: at, insert: `${line}\n` }
    }
    return { from: 0, to: 0, insert: `---\n${line}\n---\n\n` }
  }

  const field = frontmatter.fields.find((f) => f.key === key)
  if (field) {
    const from = text.lastIndexOf('\n', field.keyRange.from - 1) + 1
    return { from, to: lineEnd(text, field.valueRange?.to ?? field.keyRange.to), insert: line }
  }

  const name = frontmatter.fields.find((f) => f.key === 'name')
  const at = name ? lineEnd(text, name.valueRange?.to ?? name.keyRange.to) + 1 : frontmatter.yamlFrom
  return { from: at, to: at, insert: `${line}\n` }
}

export function applyTextChange(text: string, change: TextChange | null): string {
  return change ? text.slice(0, change.from) + change.insert + text.slice(change.to) : text
}
