import { readdirSync, readFileSync, writeFileSync, mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { parseDocument, isMap, stringify } from 'yaml'
import { parseDsl } from '../src/document/dsl.ts'

const out = 'experiments/results/quality-generation-2026-12-08'
const dest = join(out, 'salvage')
mkdirSync(dest, { recursive: true })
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
function normHeader(text: string) {
  const m = /^:::header\s*\r?\n([\s\S]*?)\r?\n:::\s*$/m.exec(text)
  if (!m) return text
  let body = m[1]
  body = body.replace(/^(\s*[A-Za-z][\w-]*:\s*)(@[^\s#]+)\s*$/gm, (_, k, v) => `${k}"${v}"`)
  const doc = parseDocument(body)
  if (!doc.errors.length && isMap(doc.contents)) {
    const contacts: any = doc.get('contacts')
    if (isMap(contacts)) {
      const phone = contacts.get('phone')
      if (phone) { doc.set('phone', phone); contacts.delete('phone'); body = stringify(doc.toJS(), { lineWidth: 0 }).trimEnd() }
    } else if (typeof contacts === 'string' && /^\+?\d/.test(contacts)) {
      doc.set('phone', contacts); doc.delete('contacts'); body = stringify(doc.toJS(), { lineWidth: 0 }).trimEnd()
    }
  }
  return `:::header\n${body}\n:::`
}
const dummy = ':::text[Проверка]\nТекст\n:::'
function headerDoc(header: string) {
  const d = parseDsl(header + '\n\n' + dummy)
  return d.document
}
function makeDocument(header: string) {
  const h = headerDoc(header)
  return { ...h, sections: [] }
}
function textBlock(title: string, content: string) {
  return `:::text\n${stringify({ title }, { lineWidth: 0 }).trimEnd()}\n\n${content.trim()}\n:::`
}
function fixAmenities(block: string) {
  const m = /^:::amenities\s*\[([^\]]*)\]\s*\r?\n([\s\S]*?)\r?\n:::\s*$/.exec(block)
  if (!m) return block
  return `:::amenities\ntitle: ${JSON.stringify(m[1])}\n${m[2]}\n:::`
}
function splitServices(block: string) {
  const lines = block.split(/\r?\n/)
  const tableStart = lines.findIndex(l=>/^\s*\|/.test(l))
  if (tableStart < 0) return [block]
  let tableEnd = tableStart
  while (tableEnd+1 < lines.length && /^\s*\|/.test(lines[tableEnd+1])) tableEnd++
  const opening = lines[0]
  const header = opening.trimEnd()
  const table = [header, ...lines.slice(tableStart, tableEnd+1), ':::'].join('\n')
  const rest = lines.slice(tableEnd+1).filter(l=>!/^:::\s*$/.test(l)).join('\n').trim()
  return rest ? [table, textBlock('Дополнительно', rest)] : [table]
}

let total=0, ok=0
const report: any[] = []
for (const f of files.sort()) {
  const d = JSON.parse(readFileSync(join(out, f), 'utf8'))
  if (!d.config.id.startsWith('dsl_')) continue
  if (d.outcome === 'valid') continue
  const a = d.attempts?.[0]
  if (!a?.reply?.text) continue
  total++
  const bs = blocks(a.reply.text)
  let header = normHeader(bs.find(b=>b.name==='header')?.text ?? '')
  try { makeDocument(header) } catch { report.push({file:f, ok:false, reason:'header'}); continue }
  const sections: string[] = []
  for (const b of bs.filter(b=>b.name!=='header')) {
    let candidates = [b.text]
    if (b.name==='amenities') candidates = [fixAmenities(b.text)]
    if (b.name==='services') candidates = splitServices(b.text)
    let kept = false
    for (const c of candidates) {
      try {
        parseDsl(header + '\n\n' + c)
        sections.push(c); kept = true
      } catch { /* try next */ }
    }
    if (!kept) report.push({file:f, dropped:b.name})
  }
  const full = [header, ...sections].join('\n\n')
  try {
    const parsed = parseDsl(full)
    ok++
    writeFileSync(join(dest, f), JSON.stringify(parsed.document, null, 2))
    report.push({file:f, ok:true, sections:parsed.document.sections.map(s=>s.type)})
  } catch (e) {
    report.push({file:f, ok:false, reason:String(e).slice(0,120)})
  }
}
console.log('salvaged', ok, '/', total)
for (const r of report) console.log(r)
