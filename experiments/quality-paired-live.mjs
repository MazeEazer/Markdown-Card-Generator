import { pathToFileURL } from 'node:url'
import { preflightLive, limitLiveFetch } from './live-guard.mjs'
import { generateSite as newGenerate } from '../src/document/generation/generate.ts'
import { buildSystemPrompt as newPrompt } from '../src/document/generation/prompt.ts'
import { readDsl, serializeDsl, parseDsl } from '../src/document/dsl.ts'
import { validateDocument } from '../src/document/validate.ts'
import { askGigaChat } from '../supabase/functions/_shared/gigachat.ts'

const [baseline, out, criteriaPath = 'experiments/quality-holdout-final.json', protocolPath = 'experiments/QUALITY_FINAL_PROTOCOL.md'] = Deno.args
if (!baseline || !out) throw Error('Укажите checkout f9e8dc6 и новый каталог')
await preflightLive()
const oldRoot = pathToFileURL(baseline.replace(/\/$/, '') + '/')
const { generateSite: oldGenerate } = await import(new URL('src/document/generation/generate.ts', oldRoot))
const { buildSystemPrompt: oldPrompt, DSL_EXAMPLE: oldExample } = await import(new URL('src/document/generation/prompt.ts', oldRoot))
if (parseDsl(oldExample).document.sections.length !== 11) throw Error('Предпроверка старого DSL')
if (!Deno.env.get('GIGACHAT_CA_CERT_B64')) {
  const ca = Deno.readFileSync('certs/russian_trusted_ca_bundle.pem')
  Deno.env.set('GIGACHAT_CA_CERT_B64', btoa(String.fromCharCode(...ca)))
}
const criteria = JSON.parse(Deno.readTextFileSync(criteriaPath))
if (criteria.length !== 6) throw Error('Ожидается шесть замороженных сценариев')
await Deno.mkdir(out, { mode: 0o700 })
const write = (name, value) => Deno.writeTextFileSync(out + '/' + name, JSON.stringify(value, null, 2) + '\n', { mode: 0o600 })
write('criteria.json', criteria)
Deno.copyFileSync(protocolPath, out + '/PROTOCOL.md')

const native = globalThis.fetch
let label = ''
let post = 0
let oauth = 0
let repairs = false
let phasePosts = 0
const network = limitLiveFetch({ directory: out + '/reservations', limit: 16, fetchProvider: async (input, init) => {
  const url = new URL(input instanceof Request ? input.url : input)
  if (url.pathname === '/api/v2/oauth') { oauth++; return native(input, init) }
  phasePosts++
  const index = ++post
  const record = { index, label, request: JSON.parse(init.body) }
  write('post-' + index + '.json', record)
  const start = performance.now()
  try {
    const response = await native(input, init)
    const raw = await response.clone().text()
    write('post-' + index + '.json', { ...record, status: response.status, raw, latencyMs: performance.now() - start })
    return response
  } catch (error) {
    write('post-' + index + '.json', { ...record, error: String(error), latencyMs: performance.now() - start })
    throw error
  }
} })
globalThis.fetch = (input, init) => {
  const url = new URL(input instanceof Request ? input.url : input)
  if (post + oauth >= 16) throw Error('Общий предел POST, включая OAuth')
  if (url.pathname === '/v1/chat/completions' && phasePosts >= (repairs ? 4 : 12)) throw Error('Лимит фазы POST')
  return network(input, init)
}
const variants = { old: { gen: oldGenerate, prompt: oldPrompt }, new: { gen: newGenerate, prompt: newPrompt } }
const model = 'GigaChat-3-Ultra'
const saved = []
for (const [index, scenario] of criteria.entries()) {
  for (const prompt of index % 2 ? ['new','old'] : ['old','new']) {
    label = `${scenario.id}/${prompt}/initial`
    const started = performance.now()
    const system = variants[prompt].prompt()
    const request = 'Описание бизнеса:\n' + scenario.description
    const row = { scenario, prompt, system, request }
    try {
      row.reply = await askGigaChat(model, system, request, 50_000)
    } catch (error) { row.error = String(error) }
    row.latencyMs = performance.now() - started
    saved.push(row)
    write('initial-' + scenario.id + '-' + prompt + '.json', row)
    console.log(label, row.reply?.finishReason ?? row.error)
  }
}
repairs = true
phasePosts = 0
const noRepair = new Error('В офлайн-срезе повтор отключён')
async function run(row, processor, live) {
  let calls = 0
  let needsRepair = false
  const result = await variants[processor].gen({
    model, description: row.scenario.description, deadlineMs: 120_000, requestTimeoutMs: 50_000, minAttemptMs: 1000,
    askGigaChat: async (_, system, request, timeout) => {
      if (++calls === 1) return row.reply
      needsRepair = true
      if (!live || phasePosts >= 4) throw noRepair
      label = `${row.scenario.id}/${row.prompt}/repair`
      const envelope = { system, request }
      write('repair-prompt-' + row.scenario.id + '-' + row.prompt + '.json', envelope)
      return await askGigaChat(model, system, request, timeout)
    },
  })
  const dsl = result.document ? serializeDsl(result.document) : null
  return { ...result, needsRepair, dsl, diagnostics: result.document ? validateDocument(result.document) : [] }
}
for (const row of saved.filter(({ reply }) => reply).sort((a, b) => Number(b.prompt === 'new') - Number(a.prompt === 'new'))) {
  const stem = row.scenario.id + '-' + row.prompt
  const raw = readDsl(row.reply.text.trim())
  write('raw-analysis-' + stem + '.json', raw)
  let own
  for (const processor of ['old','new']) {
    const processed = await run(row, processor, false)
    write('first-' + stem + '-' + processor + '.json', processed)
    if (processed.dsl) Deno.writeTextFileSync(out + '/first-' + stem + '-' + processor + '.md', processed.dsl)
    if (processor === row.prompt) own = processed
  }
  const final = own.needsRepair && phasePosts < 4 && post + oauth < 16 ? await run(row, row.prompt, true) : own
  write('final-' + stem + '.json', final)
  if (final.dsl) Deno.writeTextFileSync(out + '/final-' + stem + '.md', final.dsl)
  console.log(stem, own.outcome, final.outcome)
}
write('budget.json', { post, oauth, repairPosts: phasePosts })
