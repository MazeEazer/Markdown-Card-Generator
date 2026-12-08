import { readdirSync, readFileSync, existsSync, mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { createHash } from 'node:crypto'
import { generateSite } from '../src/document/generation/generate.ts'
import { decodeModelDsl, decodeModelJson } from '../src/document/generation/decode.ts'
import { readDsl, serializeDsl, parseDsl } from '../src/document/dsl.ts'
import { validateDocument } from '../src/document/validate.ts'
import { inspectSite } from './evaluate.mjs'

const [historic, recent, sever, blocks, out] = process.argv.slice(2)
if (!out) throw Error('Укажите архивы ранних и поздних прогонов, журнал Севера, каталог поблочных прогонов и выход.')
const read = (file) => JSON.parse(readFileSync(file, 'utf8'))
const files = (dir, regex) => existsSync(dir) ? readdirSync(dir).filter((file) => regex.test(file)).sort() : []
const corpus = new Map()
const exclusions = []
function add(source, scenario, reply, group, format) {
  if (!reply?.text || typeof scenario?.description !== 'string') {
    exclusions.push({ source, reason: 'нет текста или исходного описания' })
    return
  }
  format ??= /^\s*(?:```json\s*)?\{/i.test(reply.text) ? 'json' : 'dsl'
  const id = createHash('sha256').update(JSON.stringify([scenario.description, reply.text, reply.finishReason, format])).digest('hex').slice(0, 16)
  const existing = corpus.get(id)
  if (existing) { existing.sources.push(source); return }
  corpus.set(id, { id, sources: [source], scenario, reply, group, format })
}
function addJournal(path, scenario, group, rows) {
  for (const row of rows.filter(({ stage }) => stage === 'model')) {
    add(path + '/attempt-' + row.attempt, scenario, { text: row.output, finishReason: row.finish_reason ?? undefined }, group)
  }
}
function archives(root) {
  for (const entry of readdirSync(root, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue
    const dir = join(root, entry.name)
    if (!existsSync(join(dir, 'manifest.json'))) continue
    const manifest = read(join(dir, 'manifest.json'))
    for (const job of manifest.plan ?? []) {
      const file = join(dir, 'records', job.id + '.json')
      if (!existsSync(file)) continue
      const record = read(file)
      addJournal(entry.name + '/' + job.id, job.case, manifest.mode === 'mock' ? 'mock' : 'archive', record.journal?.rows ?? [])
    }
    if (entry.name === 'two-stage-2-6-7') {
      for (const file of files(dir, /^\d+\.json$/)) {
        const record = read(join(dir,file))
        for (const call of record.calls.filter(({ stage }) => /document|generat/i.test(stage))) {
          add(entry.name + '/' + file, record.case, call.reply, 'archive')
        }
      }
    }
  }
}
archives(historic)
const rows = read(sever)
addJournal('sever', { id: 'sever', description: rows[0].prompt }, 'archive', rows)

const criteria = read(join(recent,'quality-final-live','criteria.json'))
const numbered = (id) => criteria.find((scenario) => scenario.id === id)
for (const file of files(join(recent,'quality-final-live'), /^initial-.*\.json$/)) {
  const row = read(join(recent,'quality-final-live',file))
  add('quality-final-live/' + file, row.scenario, row.reply, 'quality')
}
for (const file of files(join(recent,'quality-final-live'), /^final-.*\.json$/)) {
  const row = read(join(recent,'quality-final-live',file))
  row.attempts.slice(1).forEach(({ reply }, index) => add('quality-final-live/' + file + '/' + (index + 2), numbered(file.slice(6,8)), reply, 'quality'))
}
for (const segment of ['critique-live','extract-generate-live','extract-plan-generate-live']) {
  for (const file of files(join(recent,segment), /^\d\d\.json$/)) {
    const row = read(join(recent,segment,file))
    add(segment + '/' + file, numbered(file.slice(0,2)), row.generation?.attempts[0]?.reply ?? row.reply, 'quality')
  }
}
for (const run of ['run-01','run-02']) {
  const base = join(blocks,run)
  const cases = read(join(base,'criteria.json'))
  for (const file of files(base,/^post-\d+\.json$/)) {
    const row = read(join(base,file))
    const [id] = row.label.split('/')
    const body = row.raw ? JSON.parse(row.raw) : {}
    const reply = body.choices?.[0]
    if (row.request.messages.some(({ content }) => content.startsWith('Исправь только перечисленные блоки'))) {
      exclusions.push({ source: run + '/' + file, reason: 'ответ запрошен только на отдельные блоки' })
      continue
    }
    add('block-repair/' + run + '/' + file, cases.find((scenario) => scenario.id === id),
      { text: reply?.message?.content, finishReason: reply?.finish_reason }, run === 'run-01' && row.phase !== 'initial' ? 'environment-error' : 'quality')
  }
}

const norm = (value) => value.toLowerCase().replaceAll('ё', 'е').replace(/[^\p{L}\p{N}]+/gu, ' ').trim()
function leaves(value, path = '') {
  if (typeof value === 'string') return [{ path, value }]
  if (!value || typeof value !== 'object') return []
  if (Array.isArray(value)) return value.flatMap((item,index) => leaves(item,
    path + '[' + (item?.title || item?.key || item?.type || index) + ']'))
  return Object.entries(value).flatMap(([key,item]) => leaves(item, path + '.' + key))
}
function changes(before, after, description, stage) {
  const next = new Map(leaves(after).map(({ path, value }) => [path, value]))
  const remaining = new Set(leaves(after).map(({ value }) => norm(value)))
  const input = norm(description)
  return leaves(before).flatMap(({ path, value }) => {
    const replacement = next.get(path)
    if (replacement === value) return []
    const key = norm(value)
    return [{ stage, path, value, replacement: replacement ?? null,
      state: remaining.has(key) ? 'сохранено/перемещено' : replacement ? 'заменено' : 'удалено',
      exactTextInSource: Boolean(key && (' ' + input + ' ').includes(' ' + key + ' ')),
    }]
  })
}

mkdirSync(out, { recursive: false, mode: 0o700 })
const ledger = []
const results = []
const eligibleChecks = new Set(['field','address','price','priced-count','hours','contact','no-contacts','booking-phone','amenity','review','private-address'])
for (const row of corpus.values()) {
  const { id, scenario, reply, format } = row
  const decode = format === 'json' ? decodeModelJson : decodeModelDsl
  const decoded = decode(reply.text, scenario.description, reply.finishReason)
  const readRaw = format === 'dsl' ? readDsl(reply.text.trim()).raw : decoded.raw
  const variants = {}
  for (const mode of ['current','minimal','gentle']) {
    let previous
    const events = []
    const result = await generateSite({
      format, description: scenario.description, model: 'GigaChat-3-Ultra',
      deadlineMs: 1000, minAttemptMs: 1001, now: () => 0, askGigaChat: async () => reply,
      postprocessingAudit: { mode, audit(stage, document) {
        if (stage === 'decoded') previous = decoded.ok ? readRaw : decoded.raw ?? readRaw
        if (previous) events.push(...changes(previous, document, scenario.description, stage === 'decoded' ? 'decode-or-recover' : stage))
        previous = structuredClone(document)
      } },
    })
    const dsl = result.document ? serializeDsl(result.document) : null
    if (previous && result.document) events.push(...changes(previous, result.document, scenario.description, 'final-selection'))
    const judged = inspectSite({
      case: { checks: (scenario.checks ?? []).filter(({ kind }) => eligibleChecks.has(kind)) },
      state: 'complete', outcome: result.outcome, documentFormat: 'dsl', document: result.document, markdown: dsl,
    })
    let structurallyValid = false
    if (dsl) {
      try { structurallyValid = !validateDocument(parseDsl(dsl).document).some(({ severity }) => severity === 'error') } catch {}
    }
    const privateHits = (scenario.private ?? scenario.privateMarkers ?? []).filter((marker) =>
      marker.length > 2 && norm(dsl).includes(norm(marker)))
    const fixed = (result.attempts[0]?.document ?? result.recovery?.document)?.fixedCodes ?? []
    variants[mode] = { outcome: result.outcome, dsl, structurallyValid, checks: judged.checks, privateHits,
      fixed, diagnostics: result.attempts[0]?.decodeDiagnostics, warnings: judged.diagnostics }
    for (const event of events) ledger.push({ id, mode, ...event })
  }
  results.push({ ...row, variants })
}
for (const [file,value] of [['results.json',results],['changes.json',ledger],['exclusions.json',exclusions]]) {
  writeFileSync(join(out,file), JSON.stringify(value,null,2)+'\n',{mode:0o600})
}
console.log({ unique: results.length, events: ledger.length, excluded: exclusions.length })
