// Живой A/B: текущий DSL (824b259) против типизированных заголовков (bac5fa0).
// Скрипт не меняет продукт: он только вызывает существующие промпты, парсеры и
// очистку. Перед первым POST фиксирует хеши кода и промптов; при возобновлении
// отказывается работать, если что-то изменилось.
//
// Запуск без сети (проверка плана и парсеров):
//   npx deno@2.9.6 run --config supabase/functions/generate-site/deno.json \
//     --allow-read --allow-env=GIGACHAT_AUTH_KEY,GIGACHAT_SCOPE,GIGACHAT_CA_CERT_B64,LOG_TOKENS,LOG_STREAM \
//     experiments/typed-ab-live.ts --dry-run
//
// Живой запуск (ровно один раз, бюджет 24 POST, OAuth отдельно):
//   npx deno@2.9.6 run --config supabase/functions/generate-site/deno.json \
//     --env-file=.env.tatnet.local \
//     --allow-read --allow-write --allow-run=git \
//     --allow-env=GIGACHAT_AUTH_KEY,GIGACHAT_SCOPE,GIGACHAT_CA_CERT_B64,LOG_TOKENS,LOG_STREAM \
//     --allow-net=ngw.devices.sberbank.ru:9443,api.giga.chat:443 \
//     experiments/typed-ab-live.ts --live
import { createHash } from 'node:crypto'
import { join, resolve } from 'node:path'
import { parseArgs } from 'node:util'
import { askGigaChat } from '../supabase/functions/_shared/gigachat.ts'
import { limitLiveFetch, preflightLive } from './live-guard.mjs'
import { buildSystemPrompt, DSL_EXAMPLE } from '../src/document/generation/prompt.ts'
import { buildTypedSystemPrompt, TYPED_DSL_EXAMPLE } from './typed-prompt.ts'
import { buildRepairRequest, decodeModelDsl, DRAFT_NAME, recoverDocument } from '../src/document/generation/decode.ts'
import { cleanDocument } from '../src/document/generation/cleanDocument.ts'
import { documentSchema, type DocumentJson } from '../src/document/schema/document.ts'
import { validateDocument, validateGeneratedStructure, validateSection, type Diagnostic } from '../src/document/validate.ts'
import { normalizeRating } from '../src/document/domain/rating.ts'
import { parseDsl, serializeDsl } from '../src/document/dsl.ts'
import { parseTypedDsl, recoverTypedDsl, serializeTypedDsl } from '../src/document/typedDsl.ts'
import type { GenerationModel } from '../src/document/generation/generate.ts'

type Arm = 'current' | 'typed'
type Case = {
  id: string
  title: string
  description: string
  mustKeep: string[]
  mustNotInvent: string[]
}
type Reply = {
  text: string
  finishReason?: string
  tokensIn?: number
  tokensOut?: number
  tokensPrecached?: number
  responseModel?: string
}
type Attempt = {
  attempt: number
  request: string
  startedAt: string
  latencyMs: number
  reply?: Reply
  error?: string
  strict?: ParseInfo
  process?: ProcessSummary
}
type ParseInfo = {
  ok: boolean
  source: string
  error?: string
  diagnostics: Diagnostic[]
}
type ProcessResult = {
  source: string
  parsedOk: boolean
  document: DocumentJson | null
  diagnostics: Diagnostic[]
  fixedCodes: string[]
  errors: Diagnostic[]
  recovered: boolean
}
type ProcessSummary = {
  parsedOk: boolean
  recovered: boolean
  score: number
  errorCodes: string[]
  warningCodes: string[]
  fixedCodes: string[]
  sections: string[]
  documentName?: string
}
type Run = {
  arm: Arm
  config: { id: Arm; label: string; systemPromptHash: string; systemPromptChars: number }
  case: Case
  order: number
  status: 'first-done' | 'done' | 'error' | 'stopped'
  startedAt: string
  finishedAt?: string
  needsRepair: boolean
  repairSent: boolean
  repairError?: string
  first: Attempt
  repair?: Attempt
  attempts?: Attempt[]
  chosen?: 'first' | 'repair'
  outcome?: string
  document?: DocumentJson
  finalDiagnostics?: Diagnostic[]
  fixedCodes?: string[]
  finalSource?: string | null
  finalSourceError?: string | null
}

const args = parseArgs({
  args: Deno.args,
  options: {
    out: { type: 'string', default: 'experiments/results/typed-headings-ab-2026-12-08' },
    live: { type: 'boolean', default: false },
    'dry-run': { type: 'boolean', default: false },
    resume: { type: 'boolean', default: false },
    model: { type: 'string', default: 'GigaChat-3-Ultra' },
    budget: { type: 'string', default: '24' },
    repairs: { type: 'string', default: '12' },
    timeout: { type: 'string', default: '55000' },
  },
})
const out = resolve(args.values.out!)
const model = args.values.model as GenerationModel
const budget = Number(args.values.budget)
const repairLimit = Number(args.values.repairs)
const timeout = Number(args.values.timeout)
const dryRun = Boolean(args.values['dry-run'])
const live = Boolean(args.values.live)

if (!dryRun && !live) throw new Error('Укажите --dry-run или --live')
if (dryRun && live) throw new Error('Нельзя одновременно --dry-run и --live')
if (!Number.isInteger(budget) || budget < 1 || budget > 24) throw new Error('Бюджет POST должен быть от 1 до 24')
if (!Number.isInteger(repairLimit) || repairLimit < 0 || repairLimit > 12) throw new Error('Лимит исправлений должен быть от 0 до 12')

const cases = JSON.parse(Deno.readTextFileSync('experiments/quality-generation-cases.json')) as Case[]
if (cases.length !== 6) throw new Error(`Ожидались 6 описаний, найдено ${cases.length}`)

const currentSystem = buildSystemPrompt({ format: 'dsl' })
const typedSystem = buildTypedSystemPrompt()
const sampleDiagnostics: Diagnostic[] = [{ severity: 'error', code: 'sample', message: 'Пример ошибки.' }]
const currentRepairSample = buildRepairRequest('Пример описания.', DSL_EXAMPLE, sampleDiagnostics, 'dsl')
const typedRepairSample = buildTypedRepairRequest('Пример описания.', TYPED_DSL_EXAMPLE, sampleDiagnostics)

const sha256 = (text: string) => createHash('sha256').update(text).digest('hex')
const promptInfo = (text: string) => ({ chars: text.length, sha256: sha256(text) })

const sourceFiles = [
  'src/document/generation/prompt.ts',
  'src/document/generation/decode.ts',
  'src/document/generation/normalize.ts',
  'src/document/generation/blocks.ts',
  'src/document/generation/cleanDocument.ts',
  'src/document/generation/generate.ts',
  'src/document/dsl.ts',
  'src/document/typedDsl.ts',
  'src/document/validate.ts',
  'src/document/schema/document.ts',
  'src/document/schema/header.ts',
  'src/document/schema/blocks.ts',
  'src/document/schema/amenities.ts',
  'supabase/functions/_shared/gigachat.ts',
  'experiments/typed-prompt.ts',
  'experiments/live-guard.mjs',
  'experiments/quality-generation-cases.json',
  'experiments/quality-fact-audit.py',
  'experiments/typed-ab-live.ts',
]

function fileHash(path: string): string {
  try {
    return sha256(Deno.readTextFileSync(path))
  } catch {
    return 'missing'
  }
}

async function gitValue(...args: string[]): Promise<string> {
  try {
    const result = await new Deno.Command('git', { args, stdout: 'piped', stderr: 'null' }).output()
    return new TextDecoder().decode(result.stdout).trim()
  } catch {
    return 'unknown'
  }
}

function stripOuterFence(raw: string): string {
  const text = raw.trim()
  return text.match(/^(`{3,}|~{3,})(?:markdown|md)?[ \t]*\r?\n([\s\S]*?)\r?\n\1$/i)?.[2] ?? text
}

function strictParse(arm: Arm, raw: string): ParseInfo {
  const source = stripOuterFence(raw)
  try {
    const parsed = arm === 'current' ? parseDsl(source) : parseTypedDsl(source)
    const document = (parsed as { document: DocumentJson }).document
    return {
      ok: true,
      source,
      diagnostics: [...validateGeneratedStructure(document), ...validateDocument(document)],
    }
  } catch (error) {
    return {
      ok: false,
      source,
      error: error instanceof Error ? error.message : String(error),
      diagnostics: [{ severity: 'error', code: `${arm}-parse`, message: error instanceof Error ? error.message : String(error) }],
    }
  }
}

function finalizeDocument(document: DocumentJson, description: string, fixedCodes: string[], recovering: boolean) {
  cleanDocument(document, description, fixedCodes, !recovering)
  if (recovering) {
    document.sections = document.sections.filter((section) => {
      const invalid = validateSection(section).some(({ severity }) => severity === 'error')
      if (invalid) fixedCodes.push('recovery-section-invalid')
      return !invalid
    })
  }
  const diagnostics = [...validateGeneratedStructure(document), ...validateDocument(document)]
  document.name = document.name.trim()
  for (const section of document.sections) {
    if (section.type !== 'reviews') continue
    for (const review of section.items) {
      const rating = review.rating && normalizeRating(review.rating)
      if (rating) review.rating = String(rating)
    }
  }
  return { document, diagnostics }
}

function processCurrent(raw: string, description: string, finishReason?: string): ProcessResult {
  const fixedCodes: string[] = []
  const decoded = decodeModelDsl(raw, description, finishReason)
  const diagnostics = [...decoded.diagnostics]
  let document: DocumentJson | null = null
  let recovered = false
  if (decoded.ok) {
    fixedCodes.push(...decoded.fixedCodes)
    const finished = finalizeDocument(decoded.document, description, fixedCodes, false)
    document = finished.document
    diagnostics.push(...finished.diagnostics)
  } else if (decoded.raw) {
    const recoveredDocument = recoverDocument(decoded.raw, description)
    if (recoveredDocument) {
      recovered = true
      const finished = finalizeDocument(recoveredDocument, description, fixedCodes, true)
      document = finished.document
      diagnostics.push(...finished.diagnostics)
    }
  }
  return {
    source: decoded.source,
    parsedOk: decoded.ok,
    document,
    diagnostics,
    fixedCodes,
    errors: diagnostics.filter(({ severity }) => severity === 'error'),
    recovered,
  }
}

function processTyped(raw: string, description: string): ProcessResult {
  const source = stripOuterFence(raw)
  const fixedCodes: string[] = []
  const diagnostics: Diagnostic[] = []
  let document: DocumentJson | null = null
  let parsedOk = false
  let recovered = false
  try {
    const parsed = parseTypedDsl(source)
    parsedOk = true
    const finished = finalizeDocument(parsed.document, description, fixedCodes, false)
    document = finished.document
    diagnostics.push(...finished.diagnostics)
  } catch (error) {
    diagnostics.push({
      severity: 'error',
      code: 'typed-parse',
      message: error instanceof Error ? error.message : String(error),
    })
    try {
      const recoveredDocument = recoverTypedDsl(source)
      for (const message of recoveredDocument.errors) {
        diagnostics.push({ severity: 'error', code: 'typed-recover', message })
      }
      if (recoveredDocument.document) {
        recovered = true
        const finished = finalizeDocument(recoveredDocument.document, description, fixedCodes, true)
        document = finished.document
        diagnostics.push(...finished.diagnostics)
      }
    } catch (recoverError) {
      diagnostics.push({
        severity: 'error',
        code: 'typed-recover',
        message: recoverError instanceof Error ? recoverError.message : String(recoverError),
      })
    }
  }
  return {
    source,
    parsedOk,
    document,
    diagnostics,
    fixedCodes,
    errors: diagnostics.filter(({ severity }) => severity === 'error'),
    recovered,
  }
}

function processFor(arm: Arm, raw: string, description: string, finishReason?: string): ProcessResult {
  return arm === 'current' ? processCurrent(raw, description, finishReason) : processTyped(raw, description)
}

function scoreDocument(document: DocumentJson | null): number {
  if (!document) return -1
  return 1 + Number(document.name !== DRAFT_NAME) + Number(Boolean(document.phone)) +
    document.sections.reduce((total, section) => {
      if ('items' in section) return total + section.items.reduce((fields, row) => fields + Object.keys(row).length, 0)
      if (section.type === 'table') return total + section.rows.length
      if (section.type === 'hours') return total + section.lines.length
      return total + 1
    }, 0)
}

function summarize(process: ProcessResult): ProcessSummary {
  return {
    parsedOk: process.parsedOk,
    recovered: process.recovered,
    score: scoreDocument(process.document),
    errorCodes: process.errors.map(({ code }) => code),
    warningCodes: process.diagnostics.filter(({ severity }) => severity === 'warning').map(({ code }) => code),
    fixedCodes: [...new Set(process.fixedCodes)],
    sections: process.document?.sections.map(({ type }) => type) ?? [],
    documentName: process.document?.name,
  }
}

type Candidate = ProcessResult & { kind: 'first' | 'repair'; valid: boolean; score: number }

function candidate(process: ProcessResult, kind: 'first' | 'repair'): Candidate {
  return {
    ...process,
    kind,
    valid: process.parsedOk && process.errors.length === 0,
    score: scoreDocument(process.document),
  }
}

function chooseCandidate(first: Candidate, repair?: Candidate): Candidate {
  if (!repair) return first
  if (first.valid !== repair.valid) return first.valid ? first : repair
  return repair.score > first.score ? repair : first
}

function buildTypedRepairRequest(description: string, source: string, diagnostics: Diagnostic[]): string {
  return [
    `Описание бизнеса:\n${description}`,
    `Твой ответ:\n${source}`,
    `Исправь ошибки Markdown с типизированными заголовками:\n${diagnostics.slice(0, 15).map(({ message, section }) =>
      `- ${section !== undefined ? `Раздел №${section + 1}: ` : ''}${message}`).join('\n')}`,
    'Верни только документ Markdown целиком. Сохрани цены, валюту и разрешённые к публикации адреса и контакты. Удали элементы links с пустым URL целиком; не придумывай URL для заполнения схемы.',
    'Каждая секция начинается с «## тип: Заголовок». Допустимые типы: text, table, services, cards, accordion, code, hours, reviews, amenities, map, contacts. Не пиши YAML, ::: и закрывающие директивы. Неизвестный заголовок оставь обычным текстом в разделе text.',
    'Удали элементы amenities с неизвестными ключами. Подтверждённые публичные сведения без подходящего ключа сохрани в текстовом разделе.',
  ].join('\n\n')
}

function outcomeOf(chosen: Candidate): string {
  if (!chosen.document) return 'draft'
  if (chosen.valid) return chosen.kind === 'repair' ? 'valid-after-repair' : 'valid-first'
  return chosen.kind === 'repair' ? 'recovered-after-repair' : 'recovered-first'
}

function serializeFinal(arm: Arm, document: DocumentJson): { source: string | null; error: string | null } {
  try {
    return { source: arm === 'current' ? serializeDsl(document) : serializeTypedDsl(document), error: null }
  } catch (error) {
    return { source: null, error: error instanceof Error ? error.message : String(error) }
  }
}

const emptyDraft = documentSchema.parse({ name: DRAFT_NAME, sections: [] })
const systemFor = (arm: Arm) => arm === 'current' ? currentSystem : typedSystem
const systemHashFor = (arm: Arm) => arm === 'current' ? sha256(currentSystem) : sha256(typedSystem)

function writeJson(name: string, data: unknown, mode = 0o600): void {
  Deno.writeTextFileSync(join(out, name), JSON.stringify(data, null, 2) + '\n', { mode })
}

function readJson<T>(name: string): T {
  return JSON.parse(Deno.readTextFileSync(join(out, name))) as T
}

function exists(name: string): boolean {
  try {
    return Deno.statSync(join(out, name)).isFile
  } catch (error) {
    if (error instanceof Deno.errors.NotFound) return false
    throw error
  }
}

function plan(): { arm: Arm; item: Case; order: number }[] {
  return cases.flatMap((item, index) => {
    const arms: Arm[] = index % 2 === 0 ? ['current', 'typed'] : ['typed', 'current']
    return arms.map((arm, offset) => ({ arm, item, order: index * 2 + offset + 1 }))
  })
}

const files = Object.fromEntries(sourceFiles.map((path) => [path, fileHash(path)]))
const prompts = {
  currentSystem: promptInfo(currentSystem),
  typedSystem: promptInfo(typedSystem),
  currentRepairSample: promptInfo(currentRepairSample),
  typedRepairSample: promptInfo(typedRepairSample),
  currentExample: promptInfo(DSL_EXAMPLE),
  typedExample: promptInfo(TYPED_DSL_EXAMPLE),
}

const manifest = {
  experiment: 'typed-headings-ab',
  createdAt: new Date().toISOString(),
  protocol: 'experiments/TYPED_HEADINGS_AB_PROTOCOL.md',
  model,
  temperature: 0.2,
  maxTokens: 4000,
  budget,
  repairLimit,
  timeoutMs: timeout,
  cases: cases.map(({ id, title }) => ({ id, title })),
  plan: plan().map(({ arm, item, order }) => ({ order, arm, case: item.id })),
  prompts,
  files,
  git: {
    head: await gitValue('rev-parse', 'HEAD'),
    branch: await gitValue('rev-parse', '--abbrev-ref', 'HEAD'),
    status: await gitValue('status', '--porcelain'),
  },
}

if (dryRun) {
  const currentControl = processCurrent(DSL_EXAMPLE, 'Садовая мастерская в Твери, ул. Садовая, 8, garden@example.org. Обрезка 900 рублей, 45 минут.', 'stop')
  const typedControl = processTyped(TYPED_DSL_EXAMPLE, 'Садовая мастерская в Твери, ул. Садовая, 8, garden@example.org. Обрезка 900 рублей, 45 минут.')
  console.log(JSON.stringify({
    dryRun: true,
    out,
    model,
    budget,
    repairLimit,
    prompts,
    plan: manifest.plan,
    controls: {
      current: { parsedOk: currentControl.parsedOk, document: Boolean(currentControl.document), errors: currentControl.errors.map(({ code }) => code) },
      typed: { parsedOk: typedControl.parsedOk, document: Boolean(typedControl.document), errors: typedControl.errors.map(({ code }) => code) },
    },
    sourceFiles: Object.fromEntries(Object.entries(files).map(([path, hash]) => [path, hash.slice(0, 12)])),
  }, null, 2))
  Deno.exit(0)
}

await preflightLive()
if (!Deno.env.get('GIGACHAT_CA_CERT_B64')) {
  const ca = Deno.readFileSync('certs/russian_trusted_ca_bundle.pem')
  Deno.env.set('GIGACHAT_CA_CERT_B64', btoa(String.fromCharCode(...ca)))
}

Deno.mkdirSync(join(out, 'http'), { recursive: true, mode: 0o700 })
Deno.mkdirSync(join(out, 'reservations'), { recursive: true, mode: 0o700 })
if (exists('manifest.json')) {
  if (!args.values.resume) throw new Error(`Каталог ${out} уже содержит manifest.json. Для продолжения используйте --resume.`)
  const previous = readJson<typeof manifest>('manifest.json')
  const changed = [
    ...Object.entries(files).filter(([path, hash]) => previous.files[path as keyof typeof previous.files] !== hash).map(([path]) => path),
    ...Object.entries(prompts).filter(([key, value]) => JSON.stringify(previous.prompts[key as keyof typeof previous.prompts]) !== JSON.stringify(value)).map(([key]) => `prompt:${key}`),
    previous.model !== model ? 'model' : '',
    previous.budget !== budget ? 'budget' : '',
    previous.repairLimit !== repairLimit ? 'repairLimit' : '',
    previous.timeoutMs !== timeout ? 'timeout' : '',
  ].filter(Boolean)
  if (changed.length) throw new Error(`Эксперимент изменился после фиксации: ${changed.join(', ')}`)
} else {
  writeJson('manifest.json', manifest)
}

let currentRun = 'init'
let currentArm: Arm = 'current'
let currentCase = ''
let currentAttempt = 0
let httpCount = 0
let oauthCount = 0
let stopped = ''
const nativeFetch = globalThis.fetch
const network = limitLiveFetch({
  directory: join(out, 'reservations'),
  limit: budget,
  fetchProvider: async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(input instanceof Request ? input.url : String(input))
    if (url.pathname === '/api/v2/oauth') {
      const response = await nativeFetch(input, init)
      oauthCount++
      writeJson('http/oauth-last.json', { status: response.status, at: new Date().toISOString(), count: oauthCount })
      return response
    }
    const requestBody = typeof init?.body === 'string' ? JSON.parse(init.body) : null
    const id = `${currentRun}-${Date.now()}-${httpCount + 1}`
    const started = performance.now()
    const response = await nativeFetch(input, init)
    const raw = await response.clone().text()
    httpCount++
    writeJson(`http/${id}.json`, {
      run: currentRun,
      arm: currentArm,
      case: currentCase,
      attempt: currentAttempt,
      url: url.href,
      at: new Date().toISOString(),
      request: requestBody,
      status: response.status,
      latencyMs: Math.round(performance.now() - started),
      response: raw,
    })
    return response
  },
})
globalThis.fetch = network as typeof fetch

async function generate(arm: Arm, item: Case, request: string, attempt: number): Promise<Attempt> {
  currentRun = `${arm}__${item.id}__a${attempt}`
  currentArm = arm
  currentCase = item.id
  currentAttempt = attempt
  const startedAt = new Date().toISOString()
  const started = performance.now()
  try {
    const reply = await askGigaChat(model, systemFor(arm), request, timeout)
    return {
      attempt,
      request,
      startedAt,
      latencyMs: Math.round(performance.now() - started),
      reply: {
        text: reply.text,
        finishReason: reply.finishReason,
        tokensIn: reply.tokensIn,
        tokensOut: reply.tokensOut,
        tokensPrecached: reply.tokensPrecached,
        responseModel: reply.responseModel,
      },
    }
  } catch (error) {
    return {
      attempt,
      request,
      startedAt,
      latencyMs: Math.round(performance.now() - started),
      error: error instanceof Error ? error.message : String(error),
    }
  }
}

function shouldRepair(run: Run, process: ProcessResult): boolean {
  const reply = run.first.reply
  if (!reply) return false
  if (reply.finishReason === 'length' || reply.finishReason === 'blacklist') return false
  return !process.parsedOk || process.errors.length > 0 || !process.document
}

async function main(): Promise<void> {
  const jobs = plan()
  const repairJobs: { arm: Arm; item: Case; order: number; run: Run }[] = []

  for (const job of jobs) {
    if (stopped) break
    const name = `${job.arm}__${job.item.id}.json`
    if (exists(name)) {
      const existing = readJson<Run>(name)
      if (existing.status === 'done') continue
      if (existing.status === 'first-done' && existing.needsRepair) {
        repairJobs.push({ ...job, run: existing })
        continue
      }
      continue
    }
    const run: Run = {
      arm: job.arm,
      config: {
        id: job.arm,
        label: job.arm === 'current' ? 'Текущий DSL (824b259)' : 'Типизированные заголовки (bac5fa0)',
        systemPromptHash: systemHashFor(job.arm),
        systemPromptChars: systemFor(job.arm).length,
      },
      case: job.item,
      order: job.order,
      status: 'first-done',
      startedAt: new Date().toISOString(),
      needsRepair: false,
      repairSent: false,
      first: { attempt: 1, request: '', startedAt: new Date().toISOString(), latencyMs: 0 },
    }
    const attempt = await generate(job.arm, job.item, `Описание бизнеса:\n${job.item.description}`, 1)
    run.first = attempt
    if (!attempt.reply) {
      run.status = 'error'
      run.needsRepair = false
      writeJson(name, run)
      const message = attempt.error ?? ''
      if (/Достигнут жёсткий предел|busy|429|OAuth|Chat 401|время ожидания/i.test(message)) {
        stopped = message
        break
      }
      continue
    }
    const process = processFor(job.arm, attempt.reply.text, job.item.description, attempt.reply.finishReason)
    run.needsRepair = shouldRepair(run, process)
    run.first.strict = strictParse(job.arm, attempt.reply.text)
    run.first.process = summarize(process)
    writeJson(name, run)
    console.log(name, 'first', attempt.reply.finishReason ?? 'stop', process.parsedOk ? 'parsed' : 'parse-fail', run.needsRepair ? 'repair' : 'ok')
    if (run.needsRepair) repairJobs.push({ ...job, run })
  }

  let repairsSent = 0
  for (const job of repairJobs.sort((a, b) => a.order - b.order)) {
    if (stopped) break
    if (repairsSent >= repairLimit) break
    const name = `${job.arm}__${job.item.id}.json`
    if (!exists(name)) continue
    const run = readJson<Run>(name)
    if (run.status === 'done' || run.repair) {
      if (run.repair) repairsSent++
      continue
    }
    const firstReply = run.first.reply
    if (!firstReply) continue
    const firstProcess = processFor(job.arm, firstReply.text, job.item.description, firstReply.finishReason)
    const request = job.arm === 'current'
      ? buildRepairRequest(job.item.description, firstProcess.source, firstProcess.diagnostics, 'dsl')
      : buildTypedRepairRequest(job.item.description, firstProcess.source, firstProcess.diagnostics)
    const attempt = await generate(job.arm, job.item, request, 2)
    run.repair = attempt
    run.repairSent = true
    repairsSent++
    if (!attempt.reply) {
      run.repairError = attempt.error
      writeJson(name, run)
      console.log(name, 'repair-error', attempt.error)
      if (/Достигнут жёсткий предел|busy|429|OAuth|Chat 401|время ожидания/i.test(attempt.error ?? '')) {
        stopped = attempt.error ?? ''
        break
      }
      continue
    }
    const repairProcess = processFor(job.arm, attempt.reply.text, job.item.description, attempt.reply.finishReason)
    run.repair.strict = strictParse(job.arm, attempt.reply.text)
    run.repair.process = summarize(repairProcess)
    writeJson(name, run)
    console.log(name, 'repair', attempt.reply.finishReason ?? 'stop', repairProcess.parsedOk ? 'parsed' : 'parse-fail', repairProcess.errors.length ? 'errors' : 'ok')
  }

  // Финальная сборка: выбираем лучший кандидат, сохраняем документ и исходник.
  for (const job of plan()) {
    const name = `${job.arm}__${job.item.id}.json`
    if (!exists(name)) continue
    const run = readJson<Run>(name)
    if (!run.first.reply) {
      run.status = run.status === 'stopped' ? 'stopped' : 'error'
      run.outcome = 'error'
      run.document = emptyDraft
      run.finalDiagnostics = []
      run.fixedCodes = []
      run.finalSource = null
      run.finalSourceError = 'Модель не ответила.'
      run.finishedAt = new Date().toISOString()
      run.attempts = [run.first, ...(run.repair ? [run.repair] : [])]
      writeJson(name, run)
      continue
    }
    const firstProcess = processFor(job.arm, run.first.reply.text, job.item.description, run.first.reply.finishReason)
    const firstCandidate = candidate(firstProcess, 'first')
    let repairCandidate: Candidate | undefined
    if (run.repair?.reply) {
      const repairProcess = processFor(job.arm, run.repair.reply.text, job.item.description, run.repair.reply.finishReason)
      repairCandidate = candidate(repairProcess, 'repair')
      run.repair.strict = strictParse(job.arm, run.repair.reply.text)
      run.repair.process = summarize(repairProcess)
    }
    run.first.strict = strictParse(job.arm, run.first.reply.text)
    run.first.process = summarize(firstProcess)
    const chosen = chooseCandidate(firstCandidate, repairCandidate)
    const finish = run.first.reply.finishReason
    const document = finish === 'blacklist' ? emptyDraft : chosen.document ?? emptyDraft
    const serialized = serializeFinal(job.arm, document)
    run.status = 'done'
    run.finishedAt = new Date().toISOString()
    run.chosen = chosen.kind
    run.outcome = finish === 'blacklist'
      ? 'blacklist'
      : finish === 'length' && !run.repair?.reply
        ? 'length'
        : chosen.document ? outcomeOf(chosen) : 'draft'
    run.document = document
    run.finalDiagnostics = chosen.diagnostics
    run.fixedCodes = [...new Set(chosen.fixedCodes)]
    run.finalSource = serialized.source
    run.finalSourceError = serialized.error
    run.attempts = [run.first, ...(run.repair ? [run.repair] : [])]
    writeJson(name, run)
  }

  const runs = plan().map(({ arm, item }) => `${arm}__${item.id}.json`).filter(exists).map((name) => readJson<Run>(name))
  const reservedPosts = [...Deno.readDirSync(join(out, 'reservations'))]
    .filter(({ name }) => name.startsWith('post-')).length
  const summary = {
    generatedAt: new Date().toISOString(),
    stopped: stopped || null,
    httpCompletions: httpCount,
    httpPostsReserved: reservedPosts,
    oauthRequests: oauthCount,
    budget,
    repairsSent,
    repairLimit,
    runs: runs.map((run) => ({
      arm: run.arm,
      case: run.case.id,
      order: run.order,
      status: run.status,
      outcome: run.outcome ?? null,
      firstStrictValid: run.first.strict?.ok === true && !run.first.strict.diagnostics.some(({ severity }) => severity === 'error'),
      firstStrictErrors: run.first.strict?.diagnostics.filter(({ severity }) => severity === 'error').length ?? null,
      firstFinish: run.first.reply?.finishReason ?? null,
      firstTokensIn: run.first.reply?.tokensIn ?? null,
      firstTokensOut: run.first.reply?.tokensOut ?? null,
      firstLatencyMs: run.first.latencyMs,
      repairSent: run.repairSent,
      repairFinish: run.repair?.reply?.finishReason ?? null,
      repairTokensIn: run.repair?.reply?.tokensIn ?? null,
      repairTokensOut: run.repair?.reply?.tokensOut ?? null,
      repairLatencyMs: run.repair?.latencyMs ?? null,
      chosen: run.chosen ?? null,
      documentName: run.document?.name ?? null,
      sectionTypes: run.document?.sections.map(({ type }) => type) ?? [],
      finalErrors: run.finalDiagnostics?.filter(({ severity }) => severity === 'error').map(({ code }) => code) ?? [],
      fixedCodes: run.fixedCodes ?? [],
      finalSourceError: run.finalSourceError ?? null,
    })),
  }
  writeJson('summary.json', summary)
  console.log(JSON.stringify({ httpCompletions: httpCount, oauthRequests: oauthCount, repairsSent, stopped: stopped || null }, null, 2))
}

await main()
