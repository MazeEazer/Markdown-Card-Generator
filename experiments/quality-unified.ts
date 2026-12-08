import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { stringify } from 'yaml'
import { parseDsl, serializeHeader } from '../src/document/dsl.ts'
import type { DocumentJson, SectionJson } from '../src/document/schema/document.ts'
import { fencedCode } from '../src/lib/documentMarkdown.ts'

const blockYaml = { lineWidth: 0, defaultStringType: 'QUOTE_DOUBLE', defaultKeyType: 'PLAIN' } as const
function enclose(name: string, body: string) { return `:::${name}\n${body.replace(/\n+$/,'')}\n:::` }
function unifiedSection(s: SectionJson) {
  if (s.type === 'text') return enclose('text', `title: ${JSON.stringify(s.title)}\n\n${s.content}`)
  if (s.type === 'code') return `:::code\n${stringify({ title: s.title, ...(s.lang ? { lang: s.lang } : {}) }, blockYaml).trimEnd()}\n\n${fencedCode(s.code, s.lang)}\n:::`
  const { type, ...fields } = s
  return enclose(type, stringify(fields, blockYaml))
}
function unified(doc: DocumentJson) {
  return [serializeHeader(doc), ...doc.sections.map(unifiedSection)].join('\n\n')
}

const out = 'experiments/results/quality-generation-2026-12-08'
const files = readdirSync(out).filter(f => f.includes('__') && f.endsWith('.json') && !f.startsWith('http-') && f !== 'budget.json')
let total=0, ok=0
for (const f of files) {
  const d = JSON.parse(readFileSync(join(out, f), 'utf8'))
  if (!d.document) continue
  total++
  const text = unified(d.document)
  try {
    const parsed = parseDsl(text)
    const same = JSON.stringify(parsed.document) === JSON.stringify(d.document)
    if (same) ok++
    else console.log('DIFF', f, JSON.stringify(parsed.document).slice(0,200))
  } catch (e) {
    console.log('ERR', f, String(e).slice(0,300))
    if (total===1) console.log(text.slice(0,1200))
  }
}
console.log(`unified round-trip ${ok}/${total}`)
