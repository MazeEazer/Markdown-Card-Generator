import { Text } from '@codemirror/state'
import type { z } from 'zod'
import { unwrap } from '../dsl/schema/fields'
import { BLOCKS, type BlockDefinition, type BlockName } from '../dsl/schema/blocks'
import { FRONTMATTER_ALIASES } from '../dsl/schema/frontmatter'
import { stateBeforeLine } from './language'

export const TOP_KEY = /^([A-Za-zА-Яа-яЁё][\wА-Яа-яЁё-]*)\s*:/

export function canonical(key: string): string {
  const lower = key.toLowerCase()
  return Object.hasOwn(FRONTMATTER_ALIASES, lower) ? FRONTMATTER_ALIASES[lower] : key
}

export function blockDefinition(name: string | null): BlockDefinition | undefined {
  return name !== null && Object.hasOwn(BLOCKS, name) ? BLOCKS[name as BlockName] : undefined
}

export function parentKey(doc: Text, lineNumber: number): string | null {
  for (let i = lineNumber - 1; i >= 1; i--) {
    const line = doc.line(i).text
    if (line.trim() === '' || /^\s/.test(line)) continue
    const match = line.match(TOP_KEY)
    return match ? canonical(match[1]) : null
  }
  return null
}

interface FieldMeta {
  description?: string
  examples?: unknown[]
  deprecated?: boolean
}

export const fieldMeta = (schema: z.ZodType) => (unwrap(schema).meta() ?? {}) as FieldMeta

export function lineContext(text: string | Text, pos: number) {
  const doc = typeof text === 'string' ? Text.of(text.split('\n')) : text
  const line = doc.lineAt(pos)
  return { doc, line, state: stateBeforeLine(doc, line.number) }
}
