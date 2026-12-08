import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { parseDsl } from '../src/document/dsl.ts'

const out = 'experiments/results/quality-generation-2026-12-08'
const files = readdirSync(out).filter(f => f.includes('__') && f.endsWith('.json') && !f.startsWith('http-') && f !== 'budget.json')

function blocks(text: string) {
  const lines = text.split(/\r?\n/)
  const out: { name: string; text: string; start: number }[] = []
  for (let i=0;i<lines.length;i++) {
    const m = /^:::\s*([A-Za-z][\w-]*)/.exec(lines[i])
    if (!m) continue
    let j=i+1
    while (j<lines.length && !/^:::\s*$/.test(lines[j])) j++
    if (j>=lines.length) break
    out.push({ name:m[1], text:lines.slice(i,j+1).join('\n'), start:i+1 })
    i=j
  }
  return out
}

for (const f of files.sort()) {
  const d = JSON.parse(readFileSync(join(out, f), 'utf8'))
  if (!d.config.id.startsWith('dsl_')) continue
  const a = d.attempts?.[0]
  if (!a?.reply?.text) continue
  const bs = blocks(a.reply.text)
  const rawHeader = bs.find(b=>b.name==='header')?.text ?? ''
  let header = rawHeader
  let headerOk = true
  try { parseDsl(header + '\n\n:::text[Т]\nТекст\n:::') } catch { headerOk = false; header = ':::header\nname: Тест\n:::' }
  const sections = bs.filter(b=>b.name!=='header')
  const valid: string[] = [], invalid: string[] = []
  for (const b of sections) {
    try { parseDsl(header + '\n\n' + b.text); valid.push(b.name) }
    catch { invalid.push(b.name) }
  }
  if (invalid.length || d.outcome !== 'valid') {
    console.log(`${d.config.id}/${d.case.id} outcome=${d.outcome} headerOk=${headerOk} sections=${sections.length} valid=${valid.length} invalid=${invalid.join(',')||'-'} validTypes=${valid.join(',')||'-'}`)
  }
}
