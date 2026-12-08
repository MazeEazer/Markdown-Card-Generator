import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { decodeModelDsl } from '../src/document/generation/decode.ts'

const out = 'experiments/results/quality-generation-2026-12-08'
const files = readdirSync(out).filter(f => f.includes('__') && f.endsWith('.json') && !f.startsWith('http-') && f !== 'budget.json')
for (const f of files.sort()) {
  const d = JSON.parse(readFileSync(join(out, f), 'utf8'))
  const attempts = d.attempts ?? []
  if (!attempts.length) continue
  const lines: string[] = []
  for (const a of attempts) {
    if (!a.reply?.text) continue
    const dec = decodeModelDsl(a.reply.text, d.case.description, a.reply.finishReason)
    const diags = (dec as any).diagnostics ?? []
    const syntax = diags.filter((x: any) => x.code === 'dsl-syntax')
    const schema = diags.filter((x: any) => x.code === 'dsl-schema')
    lines.push(`  a${a.attempt ?? '?'} finish=${a.reply.finishReason} ok=${(dec as any).ok} syntax=${syntax.length} schema=${schema.length}`)
    for (const x of [...syntax, ...schema].slice(0, 8)) {
      lines.push(`    [${x.code}${x.section !== undefined ? ' §' + (x.section + 1) : ''}] ${x.message}`)
    }
    // raw sections present
    const raw: any = (dec as any).raw
    if (raw?.sections) {
      lines.push(`    sections(${raw.sections.length}): ` + raw.sections.map((s: any) => s?.type ?? '?').join(','))
    }
  }
  if (lines.some(l => /schema=[1-9]|syntax=[1-9]|ok=false/.test(l))) {
    console.log(`\n### ${d.config.id}/${d.case.id} outcome=${d.outcome}`)
    console.log(lines.join('\n'))
  }
}
