import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { buildSystemPrompt, DSL_EXAMPLE } from '../src/document/generation/prompt.ts'
import { decodeModelDsl } from '../src/document/generation/decode.ts'
import { parseDocument, isMap, stringify } from 'yaml'

const out = 'experiments/results/quality-generation-2026-12-08'
const files = readdirSync(out).filter(f => f.includes('__') && f.endsWith('.json') && !f.startsWith('http-') && f !== 'budget.json')
const dslPrompt = buildSystemPrompt({ format: 'dsl' })
const jsonPrompt = buildSystemPrompt({ format: 'json' })
console.log('PROMPT dsl chars', dslPrompt.length, 'lines', dslPrompt.split('\n').length)
console.log('PROMPT json chars', jsonPrompt.length, 'lines', jsonPrompt.split('\n').length)
console.log('EXAMPLE chars', DSL_EXAMPLE.length, 'lines', DSL_EXAMPLE.split('\n').length)
console.log('SCHEMA part approx chars', dslPrompt.length - DSL_EXAMPLE.length)

function normalizeHeader(text: string) {
  // header block only
  const m = /^:::header\s*\r?\n([\s\S]*?)\r?\n:::\s*$/m.exec(text)
  if (!m) return { text, changed: [] as string[] }
  let body = m[1]
  const changed: string[] = []
  // quote values starting with @
  body = body.replace(/^(\s*[A-Za-z][\w-]*:\s*)(@[^\s#]+)\s*$/gm, (_, k, v) => { changed.push('quote-at'); return `${k}"${v}"` })
  // move contacts.phone to top-level phone
  const doc = parseDocument(body)
  if (!doc.errors.length && isMap(doc.contents)) {
    const contacts: any = doc.get('contacts')
    if (isMap(contacts)) {
      const phone = contacts.get('phone')
      if (phone) {
        doc.set('phone', phone)
        contacts.delete('phone')
        changed.push('contacts-phone')
        body = stringify(doc.toJS(), { lineWidth: 0 }).trimEnd()
      }
    } else if (typeof contacts === 'string' && /^\+?\d/.test(contacts)) {
      doc.set('phone', contacts)
      doc.delete('contacts')
      changed.push('contacts-scalar')
      body = stringify(doc.toJS(), { lineWidth: 0 }).trimEnd()
    }
  }
  return { text: `:::header\n${body}\n:::` + text.slice(m[0].length), changed }
}

let first=0, ok=0, okNorm=0
const cats: Record<string, number> = {}
const normFixed: Record<string, number> = {}
for (const f of files.sort()) {
  const d = JSON.parse(readFileSync(join(out, f), 'utf8'))
  if (!d.config.id.startsWith('dsl_')) continue
  const a = d.attempts?.[0]
  if (!a?.reply?.text) continue
  first++
  const base = decodeModelDsl(a.reply.text, d.case.description, a.reply.finishReason)
  if (base.ok) { ok++; okNorm++; continue }
  const norm = normalizeHeader(a.reply.text)
  const after = decodeModelDsl(norm.text, d.case.description, a.reply.finishReason)
  if (after.ok) { okNorm++; for (const c of norm.changed) normFixed[c] = (normFixed[c]??0)+1 }
  const msgs = (base.diagnostics ?? []).map((x: any) => x.message).join(' | ')
  const tags: string[] = []
  if (/contacts: Unrecognized key: "phone"/.test(msgs)) tags.push('contacts.phone')
  if (/Unrecognized key: "delivery"/.test(msgs)) tags.push('contacts.delivery')
  if (/Plain value cannot start with reserved character @/.test(msgs)) tags.push('unquoted @')
  if (/Проверьте тело секции amenities/.test(msgs)) tags.push('amenities label+YAML')
  if (/Проверьте тело секции services/.test(msgs)) tags.push('services label+extra')
  if (/theme: Invalid option/.test(msgs)) tags.push('theme enum')
  if (/contacts: Invalid input: expected object, received string/.test(msgs)) tags.push('contacts scalar')
  if (/Invalid option: expected one of.*(?:parking|wifi)/.test(msgs)) tags.push('amenity key enum')
  if (/name: Invalid input: expected string, received undefined/.test(msgs)) tags.push('missing name')
  if (/duplicate-service/.test(msgs)) tags.push('duplicate-service')
  if (/contact-link/.test(msgs)) tags.push('contact-link')
  if (!tags.length) tags.push('other')
  for (const t of tags) cats[t]=(cats[t]??0)+1
}
console.log('\nDSL first attempts', first, 'valid base', ok, 'valid after header normalization', okNorm)
console.log('categories', cats)
console.log('fixed by normalization', normFixed)
