// Финальный живой прогон конвейера генерации на 6 новых описаниях.
// Исторический скрипт старой архитектуры: использует удалённые cleanDocument,
// groundFacts, groundContacts и validateGeneratedStructure. В текущей ветке не
// запускается; воспроизводится из отдельного checkout коммита a64a2fa.
// Используется продуктовый generateSite и настоящий askGigaChat без обходов.
// Жёсткий предел — 12 POST completions на весь прогон; OAuth считается отдельно.
//
// Без сети (проверка плана, промпта и хешей):
//   npx deno@2.9.6 run --config supabase/functions/generate-site/deno.json \
//     --allow-read --allow-run=git --allow-env=GIGACHAT_AUTH_KEY,GIGACHAT_SCOPE,GIGACHAT_CA_CERT_B64,LOG_TOKENS,LOG_STREAM \
//     experiments/final-live.ts --dry-run
//
// Живой запуск (ровно один раз):
//   npx deno@2.9.6 run --config supabase/functions/generate-site/deno.json \
//     --env-file=.env.tatnet.local \
//     --allow-read --allow-write --allow-run=git \
//     --allow-env=GIGACHAT_AUTH_KEY,GIGACHAT_SCOPE,GIGACHAT_CA_CERT_B64,LOG_TOKENS,LOG_STREAM \
//     --allow-net=ngw.devices.sberbank.ru:9443,api.giga.chat:443 \
//     experiments/final-live.ts --live
import { createHash } from 'node:crypto'
import { askGigaChat } from '../supabase/functions/_shared/gigachat.ts'
import { preflightLive } from './live-guard.mjs'
import {
  DEFAULT_MODEL,
  GENERATION_PARAMS,
  generateSite,
  type GenerationResult,
} from '../src/document/generation/generate.ts'
import { buildSystemPrompt } from '../src/document/generation/prompt.ts'
import { parseDsl, serializeDsl } from '../src/document/dsl.ts'
import { validateDocument, validateGeneratedStructure } from '../src/document/validate.ts'

const BUDGET = 12
const OUT = 'experiments/results/final-live-2026-12-08'
const CASES = 'experiments/final-live-cases.json'
const MODEL = 'GigaChat-3-Ultra'
const CHAT_URL = 'https://api.giga.chat/v1/chat/completions'
const OAUTH_PATH = '/api/v2/oauth'
// Те же параметры, что в Edge Function: бюджет цикла, таймаут запроса, запас на повтор.
const DEADLINE_MS = 120_000
const REQUEST_TIMEOUT_MS = 90_000
const MIN_ATTEMPT_MS = 20_000
const PRODUCT_FILES = [
  'src/document/generation/generate.ts',
  'src/document/generation/prompt.ts',
  'src/document/generation/decode.ts',
  'src/document/generation/cleanDocument.ts',
  'src/document/generation/groundFacts.ts',
  'src/document/generation/groundContacts.ts',
  'src/document/schema/amenities.ts',
  'supabase/functions/_shared/gigachat.ts',
]

type Case = { id: string; title: string; description: string; facts: [string, string[]][] }
type Call = {
  index: number
  caseId: string
  request: string
  startedAt: string
  latencyMs: number
  status?: number
  error?: string
  temperature?: number
  maxTokens?: number
  responseModel?: string
  finishReason?: string
  tokensIn?: number
  tokensOut?: number
  tokensPrecached?: number
  replyChars?: number
  rawFile: string
}

const live = Deno.args.includes('--live')
const dryRun = !live
const cases = JSON.parse(Deno.readTextFileSync(CASES)) as Case[]

await preflightLive({ checkOnly: dryRun })

function sha256(text: string): string {
  return createHash('sha256').update(text).digest('hex')
}
function productHashes(): Record<string, string> {
  return Object.fromEntries(PRODUCT_FILES.map((file) => [file, sha256(Deno.readTextFileSync(file))]))
}
function git(args: string[]): string {
  const result = new Deno.Command('git', { args, stdout: 'piped', stderr: 'piped' }).outputSync()
  if (result.code !== 0) throw new Error(new TextDecoder().decode(result.stderr))
  return new TextDecoder().decode(result.stdout).trim()
}

const write = (path: string, data: unknown) =>
  Deno.writeTextFileSync(`${OUT}/${path}`, JSON.stringify(data, null, 2) + '\n', { mode: 0o600 })
const exists = (path: string) => {
  try { return Deno.statSync(`${OUT}/${path}`).isFile } catch (error) {
    if (error instanceof Deno.errors.NotFound) return false
    throw error
  }
}

const systemPrompt = buildSystemPrompt()
const manifest = {
  startedAt: new Date().toISOString(),
  gitHead: git(['rev-parse', 'HEAD']),
  gitBranch: git(['branch', '--show-current']),
  productDirty: git(['status', '--porcelain', '--', 'src', 'supabase']).length > 0,
  productHashes: productHashes(),
  systemPromptHash: sha256(systemPrompt),
  systemPromptChars: systemPrompt.length,
  budget: BUDGET,
  model: MODEL,
  temperature: GENERATION_PARAMS.temperature,
  maxTokens: GENERATION_PARAMS.maxTokens,
  deadlineMs: DEADLINE_MS,
  requestTimeoutMs: REQUEST_TIMEOUT_MS,
  minAttemptMs: MIN_ATTEMPT_MS,
  cases: cases.map(({ id, title }) => ({ id, title })),
}

// Проверка плана до первого POST: описания в лимитах, хеши совпадают, грамматика жива.
if (live && manifest.productDirty) throw new Error('Продуктовый код уже изменён — прогон отменён')
if (GENERATION_PARAMS.temperature !== 0.2) throw new Error('Температура продукта не 0.2')
for (const item of cases) {
  if (item.description.length < 10 || item.description.length > 3000) throw new Error(`Длина описания вне лимита: ${item.id}`)
  const { document } = parseDsl(serializeDsl(parseDsl(dslForCheck(item)).document))
  if (!document.sections.length) throw new Error(`Пустой контрольный документ: ${item.id}`)
}
function dslForCheck(item: Case): string {
  // Контрольный разбор живого DSL без обращения к модели.
  return `:::header\nname: ${JSON.stringify(item.title)}\n:::\n\n:::text[О нас]\nПроверка.\n:::`
}
console.log(JSON.stringify({ mode: live ? 'live' : 'dry-run', cases: cases.length, budget: BUDGET,
  model: MODEL, temperature: GENERATION_PARAMS.temperature, systemPromptChars: systemPrompt.length }, null, 2))
if (dryRun) Deno.exit(0)

if (exists(`${OUT}/manifest.json`)) throw new Error('В каталоге уже есть запись прогона')
if (!Deno.env.get('GIGACHAT_CA_CERT_B64')) {
  const ca = Deno.readFileSync('certs/russian_trusted_ca_bundle.pem')
  Deno.env.set('GIGACHAT_CA_CERT_B64', btoa(String.fromCharCode(...ca)))
}

Deno.mkdirSync(`${OUT}/http`, { recursive: true, mode: 0o700 })
Deno.mkdirSync(`${OUT}/cases`, { recursive: true, mode: 0o700 })
write('manifest.json', manifest)

const nativeFetch = globalThis.fetch
let completions = 0
let oauthCalls = 0
let seq = 0
let budgetExhausted = false
let currentCaseId = 'init'
let callNumber = 0
const calls: Call[] = []

function phase(request: string): string {
  if (request.includes('Исправь только перечисленные блоки')) return 'block-repair'
  if (request.includes('Твой ответ:')) return 'repair'
  return 'first'
}

globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
  const url = new URL(input instanceof Request ? input.url : String(input))
  if (url.pathname === OAUTH_PATH) {
    oauthCalls++
    return nativeFetch(input, init)
  }
  if (url.href !== CHAT_URL) throw new Error('Запрещён внешний маршрут: ' + url.href)
  if (completions >= BUDGET) {
    budgetExhausted = true
    throw new Error('Достигнут жёсткий предел POST к модели')
  }
  completions++
  callNumber++
  const index = callNumber
  const n = ++seq
  const body = JSON.parse(String(init?.body ?? '{}'))
  if (body.model !== MODEL) throw new Error('Запрошена не та модель: ' + body.model)
  if (body.temperature !== GENERATION_PARAMS.temperature) throw new Error('Температура не 0.2: ' + body.temperature)
  if (body.max_tokens !== GENERATION_PARAMS.maxTokens) throw new Error('max_tokens не продуктовый: ' + body.max_tokens)
  const request = String(body.messages?.[1]?.content ?? '')
  const record: Record<string, unknown> = {
    index, caseId: currentCaseId, phase: phase(request), startedAt: new Date().toISOString(),
    request, model: body.model, temperature: body.temperature, maxTokens: body.max_tokens,
  }
  const started = performance.now()
  let response: Response
  try {
    response = await nativeFetch(input, init)
  } catch (error) {
    const entry: Call = { index, caseId: currentCaseId, request, startedAt: record.startedAt as string,
      latencyMs: Math.round(performance.now() - started), error: String(error), rawFile: `http/${String(n).padStart(2, '0')}-error.json`,
      temperature: body.temperature, maxTokens: body.max_tokens }
    calls.push(entry)
    write(entry.rawFile, { ...record, error: String(error), latencyMs: entry.latencyMs })
    throw error
  }
  const raw = await response.clone().text()
  let parsed: any = null
  try { parsed = JSON.parse(raw) } catch { /* сохраняем как есть */ }
  const choice = parsed?.choices?.[0]
  const entry: Call = {
    index, caseId: currentCaseId, request, startedAt: record.startedAt as string,
    latencyMs: Math.round(performance.now() - started), status: response.status,
    temperature: body.temperature, maxTokens: body.max_tokens,
    responseModel: parsed?.model, finishReason: choice?.finish_reason,
    tokensIn: parsed?.usage?.prompt_tokens, tokensOut: parsed?.usage?.completion_tokens,
    tokensPrecached: parsed?.usage?.precached_prompt_tokens,
    replyChars: choice?.message?.content?.length ?? 0,
    rawFile: `http/${String(n).padStart(2, '0')}-${currentCaseId}-${phase(request)}.json`,
  }
  calls.push(entry)
  write(entry.rawFile, { ...record, status: response.status, latencyMs: entry.latencyMs, raw })
  return response
}) as typeof fetch

function publicResult(result: GenerationResult) {
  const dsl = result.document ? serializeDsl(result.document) : null
  let roundTripOk: boolean | null = null
  let roundTripError: string | null = null
  if (dsl) {
    try {
      const parsed = parseDsl(dsl)
      roundTripOk = JSON.stringify(parsed.document) === JSON.stringify(result.document)
      if (!roundTripOk) roundTripError = 'Повторный разбор вернул другую модель'
    } catch (error) {
      roundTripOk = false
      roundTripError = String(error)
    }
  }
  return {
    outcome: result.outcome,
    failureReason: result.failureReason,
    systemPrompt: result.systemPrompt,
    document: result.document,
    dsl,
    roundTripOk,
    roundTripError,
    diagnostics: result.document
      ? [...validateGeneratedStructure(result.document), ...validateDocument(result.document)]
      : [],
    attempts: result.attempts.map((attempt) => ({
      reachedModel: attempt.reachedModel,
      latencyMs: attempt.latencyMs,
      error: attempt.error,
      request: attempt.request,
      reply: attempt.reply,
      decodeDiagnostics: attempt.decodeDiagnostics,
      fixedCodes: attempt.document?.fixedCodes,
      documentDiagnostics: attempt.document?.diagnostics,
    })),
  }
}

const startedAll = performance.now()
let stopped = false
for (const item of cases) {
  if (stopped) break
  const name = `cases/${item.id}.json`
  if (exists(name)) { console.log('skip', item.id); continue }
  currentCaseId = item.id
  const started = performance.now()
  let result: GenerationResult | null = null
  let error: string | null = null
  try {
    result = await generateSite({
      description: item.description,
      model: DEFAULT_MODEL,
      askGigaChat,
      deadlineMs: DEADLINE_MS,
      requestTimeoutMs: REQUEST_TIMEOUT_MS,
      minAttemptMs: MIN_ATTEMPT_MS,
    })
  } catch (caught) {
    error = String(caught)
  }
  const finishedAt = new Date().toISOString()
  const caseCalls = calls.filter((call) => call.caseId === item.id)
  const payload = {
    case: { id: item.id, title: item.title, description: item.description },
    startedAt: new Date(started).toISOString(),
    finishedAt,
    wallMs: Math.round(performance.now() - started),
    calls: caseCalls,
    error,
    ...(result ? publicResult(result) : {}),
    budgetExhausted,
  }
  write(name, payload)
  const outcome = result?.outcome ?? 'error'
  console.log(item.id, outcome, 'calls=' + caseCalls.length,
    'tokens=' + caseCalls.reduce((n, call) => n + (call.tokensIn ?? 0) + (call.tokensOut ?? 0), 0))
  if (budgetExhausted) {
    stopped = true
    console.log('stopped: budget exhausted')
  }
}

write('http/calls.json', { completions, oauthCalls, budget: BUDGET, budgetExhausted, calls })
write('summary.json', {
  manifest,
  finishedAt: new Date().toISOString(),
  wallMs: Math.round(performance.now() - startedAll),
  completions,
  oauthCalls,
  budget: BUDGET,
  budgetExhausted,
  productHashesAfter: productHashes(),
  productUnchanged: Object.entries(manifest.productHashes)
    .every(([file, hash]) => productHashes()[file] === hash),
  systemPromptHashAfter: sha256(buildSystemPrompt()),
})
console.log(JSON.stringify({ completions, oauthCalls, budget: BUDGET, budgetExhausted }, null, 2))
