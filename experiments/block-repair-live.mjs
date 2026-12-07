import { generateSite, ModelNotReachedError } from '../src/document/generation/generate.ts'
import { buildSystemPrompt } from '../src/document/generation/prompt.ts'
import { markdown, parseDsl, serializeDsl, serializeHeader, serializeSection } from '../src/document/dsl.ts'
import { validateDocument } from '../src/document/validate.ts'
import { askGigaChat } from '../supabase/functions/_shared/gigachat.ts'

const [out, resume] = Deno.args
if (!out) throw Error('Укажите новый закрытый каталог результатов')
await Deno.mkdir(out, { mode: 0o700 })
const write = (name, value) => Deno.writeTextFileSync(out + '/' + name, JSON.stringify(value, null, 2) + '\n', { mode: 0o600 })
const scenarios = JSON.parse(Deno.readTextFileSync('experiments/block-repair-holdout.json'))
write('criteria.json', scenarios)
Deno.copyFileSync('experiments/BLOCK_REPAIR_LIVE.md', out + '/PROTOCOL.md')
if (!Deno.env.get('GIGACHAT_CA_CERT_B64')) {
  const ca = Deno.readFileSync('certs/russian_trusted_ca_bundle.pem')
  Deno.env.set('GIGACHAT_CA_CERT_B64', btoa(String.fromCharCode(...ca)))
}

let phase = 'initial'
let label
const previousPosts = resume ? JSON.parse(Deno.readTextFileSync(resume + '/budget.json')).postCount : 0
let postCount = previousPosts
let oauth = 0
const phasePosts = { initial: 0, natural: 0, controlled: 0 }
const limits = { initial: 8, natural: 25, controlled: 7 }
const nativeFetch = globalThis.fetch
const model = 'GigaChat-3-Ultra'
globalThis.fetch = async (input, init) => {
  const url = new URL(input instanceof Request ? input.url : input)
  if (url.pathname === '/api/v2/oauth') {
    oauth++
    write('budget.json', { postCount, previousPosts, phasePosts, oauth })
    return nativeFetch(input, init)
  }
  if (url.href !== 'https://api.giga.chat/v1/chat/completions') throw Error('Внешний маршрут не разрешён')
  if (postCount >= 40 || phasePosts[phase] >= limits[phase]) throw Error('Достигнут лимит POST')
  const index = ++postCount
  phasePosts[phase]++
  const started = performance.now()
  const details = { index, label, phase, request: JSON.parse(init.body) }
  write('post-' + index + '.json', details)
  write('budget.json', { postCount, previousPosts, phasePosts, oauth })
  try {
    const response = await nativeFetch(input, init)
    const raw = await response.clone().text()
    write('post-' + index + '.json', { ...details, status: response.status, durationMs: performance.now() - started, raw })
    return response
  } catch (error) {
    write('post-' + index + '.json', { ...details, durationMs: performance.now() - started, error: String(error) })
    throw error
  }
}

const states = []
for (const scenario of scenarios) {
  if (resume) {
    const saved = JSON.parse(Deno.readTextFileSync(resume + '/initial-' + scenario.id + '.json'))
    states.push(saved)
    write('initial-' + scenario.id + '.json', saved)
    continue
  }
  label = scenario.id + '/initial'
  const started = performance.now()
  let initial
  let error
  try {
    initial = await askGigaChat(model, buildSystemPrompt(), 'Описание бизнеса:\n' + scenario.description, 45_000)
  } catch (failure) {
    error = String(failure)
  }
  const state = { ...scenario, initial, initialMs: performance.now() - started, error }
  states.push(state)
  write('initial-' + scenario.id + '.json', state)
  console.log(label, initial?.finishReason ?? error)
}

const modes = [['A', 'full'], ['B', 'single'], ['C', 'batch']]
async function evaluate(scenario, initial, kind, corrupted = []) {
  const reports = []
  for (const [mode, repairStrategy] of modes) {
    label = scenario.id + '/' + kind + '/' + mode
    let calls = 0
    const repairs = []
    const result = await generateSite({
      repairStrategy, description: scenario.description, model, deadlineMs: 120_000, requestTimeoutMs: 40_000, minAttemptMs: 1_000,
      askGigaChat: async (_, system, request, timeout) => {
        if (calls++ === 0) return initial
        const tracking = { system, request, firstPost: postCount + 1 }
        repairs.push(tracking)
        try {
          const response = await askGigaChat(model, system, request, timeout)
          tracking.response = response
          return response
        } catch (error) {
          tracking.error = String(error)
          if (error instanceof ModelNotReachedError) throw error
          throw error
        } finally { tracking.lastPost = postCount }
      },
    })
    const dsl = result.document ? serializeDsl(result.document) : null
    const canonical = result.document
      ? [serializeHeader(result.document), ...result.document.sections.map(serializeSection)]
      : []
    const report = { id: scenario.id, mode, kind, outcome: result.outcome, reason: result.failureReason, calls,
      repairs, attempts: result.attempts, diagnostics: result.document ? validateDocument(result.document) : [],
      dsl, canonical, corrupted, initial: initial.text }
    reports.push(report)
    write(kind + '-' + scenario.id + '-' + mode + '.json', report)
    if (dsl) Deno.writeTextFileSync(out + '/' + kind + '-' + scenario.id + '-' + mode + '.md', dsl)
    console.log(label, result.outcome, calls)
  }
  return reports
}

phase = 'natural'
for (const state of states.filter(({ initial }) => initial)) {
  if (limits.natural - phasePosts.natural < 4) {
    write('natural-skipped-' + state.id + '.json', { reason: 'Лимит сбалансированного пакета' })
    continue
  }
  await evaluate(state, state.initial, 'natural')
}

phase = 'controlled'
const used = new Set()
for (const count of [1, 2]) {
  for (const state of states.filter(({ id, initial }) => initial?.finishReason === 'stop' && !used.has(id))) {
    let source
    try {
      source = state.initial.text.trim()
      if (validateDocument(parseDsl(source).document).some(({ severity }) => severity === 'error')) continue
    } catch { continue }
    const nodes = markdown.parse(source).children
    const selected = []
    const types = new Set()
    for (const [index, node] of nodes.entries()) {
      if (node.type !== 'containerDirective' || node.name === 'header' || types.has(node.name)) continue
      const start = node.position.start.offset
      const end = source.indexOf('\n', start)
      if (end < 0 || !/^:{3,}[a-z]+(?:\[[^\]\n]*\])?(?:\{[^\n]*\})?[ \t]*$/.test(source.slice(start, end))) continue
      types.add(node.name)
      selected.push({ index, start, end, type: node.name })
      if (selected.length === count) break
    }
    if (selected.length < count) continue
    used.add(state.id)
    let damaged = source
    for (const { start, end } of [...selected].reverse()) {
      const opening = source.slice(start, end).trimEnd()
      const changed = opening.endsWith('}') ? opening.slice(0, -1) + ' experimentInvalid="1"}' : opening + '{experimentInvalid="1"}'
      damaged = damaged.slice(0, start) + changed + damaged.slice(end)
    }
    write('controlled-input-' + state.id + '.json', { source, damaged, selected })
    await evaluate(state, { text: damaged, finishReason: 'stop' }, 'controlled', selected)
    break
  }
}
write('budget.json', { postCount, previousPosts, phasePosts, oauth })
