import { isMap, isNode, isScalar, parseDocument as parseYamlDocument, type Node } from 'yaml'
import type { FrontmatterField, FrontmatterNode } from './ast.ts'

const HEADER = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?/

export function yamlFields(node: unknown, offset: number): FrontmatterField[] {
  if (!isMap(node)) return []
  return node.items.flatMap(({ key, value }) => {
    if (!isScalar(key) || !key.range) return []
    const range = isNode(value) ? value.range : null
    return [{
      key: String(key.value),
      keyRange: { from: offset + key.range[0], to: offset + key.range[1] },
      valueRange: range && range[0] !== range[1] ? { from: offset + range[0], to: offset + range[1] } : null,
      node: isNode(value) ? value : null,
    }]
  })
}

/** У числа без кавычек сохраняем знаки и запись, например «+79991234567». */
export function yamlValue(node: Node | null): unknown {
  if (!node) return undefined
  if (!isScalar(node)) return node.toJSON()
  if (node.value === null) return undefined
  return node.type === 'PLAIN' && node.source !== undefined ? node.source : node.value
}

export function parseFrontmatter(text: string): FrontmatterNode | null {
  const match = text.match(HEADER)
  if (!match) return null
  const yaml = parseYamlDocument(match[1])
  const yamlFrom = text.indexOf('\n') + 1
  const value: unknown = yaml.errors.length ? null : yaml.toJS()
  const data = value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {}
  return { end: match[0].length, yaml, yamlFrom, data, fields: yamlFields(yaml.contents, yamlFrom) }
}
