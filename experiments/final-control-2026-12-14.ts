import { generateSite, DEFAULT_MODEL, GENERATION_PARAMS, ModelNotReachedError, type ChatModel } from '../src/document/generation/generate.ts'
import { buildSystemPrompt } from '../src/document/generation/prompt.ts'
import { parseDsl, serializeDsl } from '../src/document/dsl.ts'
import { askGigaChat } from '../supabase/functions/_shared/gigachat.ts'

const wordingControl = Deno.args.includes('--wording')
const smallBusinessFollowup = Deno.args.includes('--small-business-followup')
const smallBusiness = smallBusinessFollowup || Deno.args.includes('--small-business')
const limit = smallBusinessFollowup ? 25 : smallBusiness ? 30 : wordingControl ? 20 : 24
const prefix = smallBusinessFollowup ? 'small-business-followup'
  : smallBusiness ? 'small-business' : wordingControl ? 'wording-control' : 'final-control'
const planPath = `experiments/${smallBusiness ? 'small-business' : prefix}-cases-2026-12-14.json`
const output = `experiments/${prefix}-records-2026-12-14.json`
const sourceCommit = smallBusinessFollowup || wordingControl
  ? Deno.args.find((arg) => arg.startsWith('--commit='))?.slice('--commit='.length)
  : smallBusiness ? 'ab32f25a97d9f43d35903e1b46634fc721582eab' : '22577978630a5522abc1552b9e3edf8924bd934c'
if (!Deno.args.includes('--replay') && !/^[a-f0-9]{40}$/.test(sourceCommit ?? '')) {
  throw new Error('Для живого прогона нужен полный хеш --commit')
}
const plan = Deno.readTextFileSync(planPath)
const cases = JSON.parse(plan) as { id: string; group: string; description: string }[]
const timing = { deadlineMs: 120_000, requestTimeoutMs: 90_000, minAttemptMs: 20_000 }
async function sha256(value: string) {
  return Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value))),
    (byte) => byte.toString(16).padStart(2, '0')).join('')
}
const systemPrompt = buildSystemPrompt()
const state = {
  sourceCommit,
  planSha256: await sha256(plan),
  promptSha256: await sha256(systemPrompt),
  model: DEFAULT_MODEL, params: GENERATION_PARAMS, timing, systemPrompt, limit,
  requests: [] as { type: 'oauth' | 'completion'; caseId: string; status?: number }[],
  runs: [] as { id: string; durationMs: number; dsl: string | null; result: Awaited<ReturnType<typeof generateSite>> }[],
}
if (Deno.args.includes('--replay')) {
  const saved = JSON.parse(Deno.readTextFileSync(output)) as typeof state
  if (state.planSha256 !== saved.planSha256 || state.promptSha256 !== saved.promptSha256) throw new Error('Промпт или план изменился')
  for (const [index, run] of saved.runs.entries()) {
    const item = cases[index]
    let cursor = 0
    let mismatch = false
    const result = await generateSite({
      description: item.description, model: DEFAULT_MODEL, ...timing,
      askGigaChat: async (_model, system, request) => {
        const attempt = run.result.attempts[cursor++]
        if (attempt?.request !== request || system !== systemPrompt) {
          mismatch = true
          throw new ModelNotReachedError('Запрос отличается от сохранённого', 'unavailable')
        }
        if (attempt.reply) return attempt.reply
        if (!attempt.reachedModel) {
          throw new ModelNotReachedError(attempt.error ?? 'Ответ отсутствует', 'unavailable')
        }
        throw new Error(attempt.error ?? 'Ответ отсутствует')
      },
    })
    if (mismatch || cursor !== run.result.attempts.length || run.id !== item.id || result.outcome !== run.result.outcome ||
        result.failureReason !== run.result.failureReason || (result.document ? serializeDsl(result.document) : null) !== run.dsl) {
      throw new Error(`Изменился исход ${run.id}`)
    }
    if (run.dsl && serializeDsl(parseDsl(run.dsl).document) !== run.dsl) throw new Error(`Изменился DSL ${run.id}`)
  }
  console.log(`Воспроизведено без сети: ${saved.runs.length}`)
  Deno.exit(0)
}

if (!Deno.env.get('GIGACHAT_AUTH_KEY')) throw new Error('GIGACHAT_AUTH_KEY не задан')
if (!Deno.env.get('GIGACHAT_CA_CERT_B64')) {
  const ca = Deno.readFileSync('certs/russian_trusted_ca_bundle.pem')
  Deno.env.set('GIGACHAT_CA_CERT_B64', btoa(String.fromCharCode(...ca)))
}
const file = Deno.openSync(output, { createNew: true, write: true, mode: 0o600 })
file.close()
const write = () => Deno.writeTextFileSync(output, JSON.stringify(state, null, 2) + '\n')
write()

const send = globalThis.fetch
let caseIndex = 0
globalThis.fetch = async (input, init) => {
  const url = new URL(input instanceof Request ? input.url : input)
  const type = url.hostname === 'ngw.devices.sberbank.ru' && url.pathname === '/api/v2/oauth' ? 'oauth'
    : url.hostname === 'api.giga.chat' && url.pathname === '/v1/chat/completions' ? 'completion' : undefined
  if (url.protocol !== 'https:' || !type) throw new Error('Неожиданный сетевой адрес')
  const stillToStart = cases.length - caseIndex - 1
  if (state.requests.length >= limit - stillToStart) throw new Error('Лимит HTTP-отправок с учётом оставшихся описаний')
  init?.signal?.throwIfAborted()
  const row: typeof state.requests[number] = { type, caseId: cases[caseIndex].id }
  state.requests.push(row)
  write()
  const response = await send(input, { ...init, redirect: 'error' })
  row.status = response.status
  write()
  return response
}

for (const item of cases) {
  const started = Date.now()
  const ask: ChatModel = (...args) => askGigaChat(...args)
  const result = await generateSite({ description: item.description, model: DEFAULT_MODEL, ...timing, askGigaChat: ask })
  state.runs.push({
    id: item.id, durationMs: Date.now() - started,
    dsl: result.document ? serializeDsl(result.document) : null,
    result,
  })
  write()
  console.log(item.id, result.outcome, result.attempts.length, state.requests.length)
  caseIndex++
}
