import { parseDsl } from '../src/document/dsl.ts'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { closeSync, existsSync, mkdirSync, openSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { setTimeout as sleep } from 'node:timers/promises'
import { parseArgs } from 'node:util'
import { createClient } from '@supabase/supabase-js'
import { DEFAULT_MODEL, GENERATION_MODELS } from '../src/document/generation/generate.ts'
import { DEFAULT_OUT, inspectSite, readJson, saveJson, writeReport } from './evaluate.mjs'

const PROMPTS = new URL('./prompts.json', import.meta.url)
const REQUEST_TIMEOUT_MS = 160_000
// Один HTTP-запуск допускает две попытки генерации, каждая с двумя повторами 429.
export const MODEL_CALLS_PER_HTTP = 6

const JOURNAL_COLUMNS = [
  'run_id', 'model', 'response_model', 'prompt_version', 'prompt_base_version', 'pipeline_version', 'params',
  'attempt', 'stage', 'request', 'output', 'is_final', 'reached_model', 'outcome', 'finish_reason', 'error',
  'diagnostics', 'errors_count', 'warnings_count', 'missing_data_count', 'fixed_codes', 'tokens_in', 'tokens_out',
  'precached_prompt_tokens', 'latency_ms', 'created_at',
].join(',')

function positive(value, name, minimum = 1) {
  const number = Number(value)
  if (!/^\d+$/.test(value ?? '') || !Number.isSafeInteger(number) || number < minimum) {
    throw new Error(`${name}: требуется целое число от ${minimum}`)
  }
  return number
}

function endpoint(value, name) {
  let url
  try { url = new URL(value) } catch { throw new Error(`Укажите URL в ${name}`) }
  const loopback = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)
  if (url.username || url.password || url.search || url.hash ||
      (url.protocol !== 'https:' && !(loopback && url.protocol === 'http:'))) {
    throw new Error(`${name}: требуется HTTPS или локальный HTTP, без секретов и параметров в URL`)
  }
  return url.href.replace(/\/$/, '')
}

function hash(value) {
  return createHash('sha256').update(value).digest('hex')
}

function gitVersion() {
  try {
    return execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim()
  } catch {
    return null
  }
}

function runnerFingerprint() {
  const digest = createHash('sha256')
  for (const file of ['run.mjs', 'evaluate.mjs', 'mock.mjs', 'prompts.json']) {
    digest.update(file).update(readFileSync(new URL(file, import.meta.url)))
  }
  return digest.digest('hex')
}

function takeLock(path) {
  const write = () => {
    const fd = openSync(path, 'wx', 0o600)
    try { writeFileSync(fd, String(process.pid)) } finally { closeSync(fd) }
  }
  try {
    write()
  } catch (error) {
    if (error.code !== 'EEXIST') throw error
    const pid = Number(readFileSync(path, 'utf8'))
    if (!Number.isSafeInteger(pid) || pid <= 0) throw new Error('Эксперимент уже запускается или файл блокировки повреждён')
    try {
      process.kill(pid, 0)
      throw new Error('Эксперимент уже выполняется другим процессом')
    } catch (check) {
      if (check.code !== 'ESRCH') throw check
    }
    if (Number(readFileSync(path, 'utf8')) !== pid) throw new Error('Эксперимент уже возобновляется другим процессом')
    unlinkSync(path)
    write()
  }
  return () => unlinkSync(path)
}

function credentials(envFile) {
  if (envFile) process.loadEnvFile(envFile)
  const { EXP_SUPABASE_URL, EXP_SUPABASE_ANON_KEY, EXP_EMAIL, EXP_PASSWORD, EXP_TEST_USER_ID, EXP_GENERATE_URL } = process.env
  if (!EXP_SUPABASE_ANON_KEY || !EXP_EMAIL || !EXP_PASSWORD || !EXP_TEST_USER_ID) {
    throw new Error('Для реального запуска нужны EXP_SUPABASE_ANON_KEY, EXP_EMAIL, EXP_PASSWORD и EXP_TEST_USER_ID')
  }
  let role
  try { role = JSON.parse(Buffer.from(EXP_SUPABASE_ANON_KEY.split('.')[1], 'base64url')).role } catch { /* Публичный sb_publishable_ ключ. */ }
  if (EXP_SUPABASE_ANON_KEY.startsWith('sb_secret_') || role === 'service_role') {
    throw new Error('Используйте публичный anon/publishable ключ Supabase')
  }
  return {
    supabaseUrl: endpoint(EXP_SUPABASE_URL, 'EXP_SUPABASE_URL'),
    generateUrl: endpoint(EXP_GENERATE_URL, 'EXP_GENERATE_URL'),
    anonKey: EXP_SUPABASE_ANON_KEY, email: EXP_EMAIL, password: EXP_PASSWORD, userId: EXP_TEST_USER_ID,
  }
}

export function liveTransport(config) {
  // Та же авторизация, что в приложении и прежних скриптах, с сессией в памяти.
  const client = createClient(config.supabaseUrl, config.anonKey, {
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
    global: {
      fetch: (url, init) => fetch(url, {
        ...init, redirect: 'error',
        signal: AbortSignal.any([AbortSignal.timeout(30_000), ...(init?.signal ? [init.signal] : [])]),
      }),
    },
  })
  let session
  async function authorize() {
    if (session?.expires_at && session.expires_at * 1000 > Date.now() + 180_000) return
    const { data, error } = await client.auth.signInWithPassword({ email: config.email, password: config.password })
    if (error || !data.session || data.user?.id !== config.userId) {
      throw new Error('Вход тестовой учётной записи не подтверждён. Проверьте конфигурацию EXP_*')
    }
    session = data.session
  }
  return {
    authorize,
    async generate(body) {
      return fetch(config.generateUrl, {
        method: 'POST',
        redirect: 'error',
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
        headers: { Authorization: `Bearer ${session.access_token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      })
    },
    async journal(runId) {
      await authorize()
      const { data, error } = await client.from('generation_logs').select(JOURNAL_COLUMNS)
        .eq('run_id', runId).eq('user_id', config.userId).eq('kind', 'generate')
        .order('attempt').order('stage')
      if (error) throw new Error('Журнал недоступен')
      return data
    },
  }
}

function decodeHttp(response, body) {
  if (response.ok && /^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i.test(body?.runId ?? '') &&
      typeof body.outcome === 'string' && (body.document === null || (body.document && typeof body.document === 'object') ||
        body.markdown === null || typeof body.markdown === 'string' || body.dsl === null || typeof body.dsl === 'string') &&
      Number.isInteger(body.attempts) && body.attempts >= 0 && body.attempts <= 2) {
    let document = body.document ?? null
    if (typeof body.dsl === 'string') {
      try {
        document = parseDsl(body.dsl).document
      } catch {
        return { state: 'uncertain', outcome: 'invalid-http-response', message: 'Сервер вернул некорректный DSL' }
      }
    }
    return {
      state: 'complete', runId: body.runId, outcome: body.outcome, markdown: body.dsl ?? body.markdown ?? null, document,
      ...(Object.hasOwn(body, 'dsl') ? { documentFormat: 'dsl' } :
        Object.hasOwn(body, 'document') ? { documentFormat: 'json' } : {}),
      ...(typeof body.failureReason === 'string' ? { failureReason: body.failureReason } : {}),
      attempts: body.attempts, message: typeof body.message === 'string' ? body.message : null,
    }
  }
  const status = response.status
  const message = typeof body?.error === 'string' ? body.error : `HTTP ${status}`
  if (status === 503 && body?.code === 'busy') return { state: 'paused', outcome: 'busy', message }
  if (status === 429 && body?.code === 'limit') return { state: 'paused', outcome: 'limit', message }
  if (status === 401 || status === 403) return { state: 'paused', outcome: 'auth-error', message }
  if (status === 400) return { state: 'complete', outcome: 'input-rejected', message }
  return { state: 'uncertain', outcome: response.ok ? 'invalid-http-response' : 'http-error', message }
}

export function buildPlan(cases, values) {
  if ([values.case, values.all, values.controls].filter(Boolean).length > 1) {
    throw new Error('Выберите один режим: --case, --all или --controls')
  }
  const selected = values.case ? cases.filter(({ id }) => id === values.case)
    : cases.filter(({ group }) => group === (values.controls ? 'control' : 'main'))
  if (!selected.length) throw new Error('В наборе нет указанного теста')
  const repeat = positive(values.repeat ?? '1', '--repeat')
  const plan = []
  for (let repetition = 1; repetition <= repeat; repetition++) {
    for (const item of selected) plan.push({ id: `${item.id}-r${repetition}`, case: item, repetition })
  }
  return plan
}

export async function execute(out, manifest, transport, { retryUncertain = false, busyRetries = 0, pause = sleep } = {}) {
  const records = join(out, 'records')
  mkdirSync(records, { recursive: true })
  const version = gitVersion()
  const fingerprint = runnerFingerprint()
  let reserved = 0
  for (const { id } of manifest.plan) {
    const path = join(records, `${id}.json`)
    if (existsSync(path)) reserved += readJson(path).requests.length * MODEL_CALLS_PER_HTTP
  }
  const stop = (reason) => ({ reason, reserved })

  for (const job of manifest.plan) {
    const path = join(records, `${job.id}.json`)
    const current = existsSync(path) ? readJson(path) : null
    if (current?.state === 'complete') {
      if (current.runId && current.journal?.status !== 'available') await saveJournal(path, current, transport)
      continue
    }
    if (['dispatching', 'uncertain'].includes(current?.state) && !retryUncertain) {
      console.log(`${job.id} — исход предыдущего запроса неизвестен, повтор пропущен`)
      continue
    }

    let remainingBusyRetries = busyRetries
    const queueDeadline = performance.now() + 120_000
    for (;;) {
      if (manifest.mode === 'live' && reserved + MODEL_CALLS_PER_HTTP > manifest.maxModelCalls) {
        return stop('Исчерпан консервативный бюджет обращений к модели')
      }
      await transport.authorize()
      const requests = existsSync(path) ? readJson(path).requests : []
      const request = {
        sentAt: new Date().toISOString(), httpStatus: null, elapsedMs: null, outcome: null, queueWaitMs: 0,
      }
      requests.push(request)
      const record = {
        ...job, requests, state: 'dispatching', model: manifest.model, mode: manifest.mode,
        sourceCodeVersion: manifest.serverCodeVersion, runnerCodeVersion: version,
        runnerFingerprint: fingerprint,
        runId: null, outcome: null, markdown: null, document: null, attempts: null, message: null,
        httpStatus: null, elapsedMs: null, totalElapsedMs: null, journal: null,
      }
      // Сначала отмечаем отправку. При обрыве нельзя доказать, что модель не приняла запрос.
      saveJson(path, record)
      reserved += MODEL_CALLS_PER_HTTP
      const started = performance.now()
      try {
        const response = await transport.generate({ description: job.case.description, model: manifest.model })
        record.httpStatus = response.status
        const body = await response.json().catch((error) => {
          if (error.name === 'TimeoutError' || error.name === 'AbortError') throw error
          return null
        })
        Object.assign(record, decodeHttp(response, body))
      } catch (error) {
        record.state = 'uncertain'
        record.outcome = error.name === 'TimeoutError' || error.name === 'AbortError' ? 'transport-timeout' : 'transport-error'
        record.message = 'Ответ не получен. Неизвестно, дошёл ли запрос до модели.'
      }
      record.elapsedMs = Math.round(performance.now() - started)
      Object.assign(request, { httpStatus: record.httpStatus, elapsedMs: record.elapsedMs, outcome: record.outcome })
      record.totalElapsedMs = activeTime(requests)
      saveJson(path, record)
      console.log(`${job.id} — ${record.outcome ?? record.state}`)
      if (record.runId) await saveJournal(path, record, transport)
      else if (record.state === 'complete') saveJson(path, inspectSite(record))

      if (record.outcome === 'busy' && remainingBusyRetries > 0 && performance.now() + 10_000 <= queueDeadline) {
        remainingBusyRetries--
        request.queueWaitMs = null
        record.totalElapsedMs = null
        saveJson(path, record)
        const waiting = performance.now()
        await pause(10_000)
        request.queueWaitMs = Math.round(performance.now() - waiting)
        record.totalElapsedMs = activeTime(requests)
        saveJson(path, record)
        if (performance.now() <= queueDeadline) continue
      }
      if (record.state === 'paused') return stop(`Пауза ${record.outcome}. Продолжите с --resume`)
      if (record.state === 'uncertain') return stop('Пауза после запроса с неизвестным исходом')
      break
    }
  }
  return stop(null)
}

function activeTime(requests) {
  if (requests.some(({ elapsedMs, queueWaitMs }) => !Number.isFinite(elapsedMs) || !Number.isFinite(queueWaitMs))) return null
  return requests.reduce((sum, { elapsedMs, queueWaitMs }) => sum + elapsedMs + queueWaitMs, 0)
}

async function saveJournal(path, record, transport) {
  try {
    const rows = await transport.journal(record.runId)
    record.journal = rows.length ? { status: 'available', rows } : { status: 'missing', rows: null }
  } catch {
    record.journal = { status: 'unavailable', rows: null }
  }
  saveJson(path, inspectSite(record))
}

const OPTIONS = {
  'dry-run': { type: 'boolean' }, live: { type: 'boolean' }, mock: { type: 'boolean' },
  all: { type: 'boolean' }, controls: { type: 'boolean' }, case: { type: 'string' },
  repeat: { type: 'string' }, resume: { type: 'boolean' }, out: { type: 'string' },
  'max-model-calls': { type: 'string' }, 'busy-retries': { type: 'string' }, 'retry-uncertain': { type: 'boolean' },
  'credentials-file': { type: 'string' }, model: { type: 'string' }, 'server-commit': { type: 'string' },
}

async function main(argv) {
  const { values } = parseArgs({ args: argv, options: OPTIONS })
  const isLive = Boolean(values.live)
  const isMock = Boolean(values.mock)
  if (isLive && isMock) throw new Error('Выберите --live или --mock')
  const dry = Boolean(values['dry-run']) || !(isLive || isMock)
  const mode = isLive ? 'live' : 'mock'
  const out = resolve(values.out ?? (isMock ? 'experiments/results/mock' : DEFAULT_OUT))
  const manifestPath = join(out, 'manifest.json')
  let manifest
  if (values.resume) {
    if (values.case || values.all || values.controls || values.repeat || values.model || values['server-commit']) {
      throw new Error('--resume использует сохранённый план, модель и версию сервера')
    }
    if (!existsSync(manifestPath)) throw new Error('Нет сохранённого эксперимента в указанном каталоге')
    manifest = readJson(manifestPath)
    if (!dry && manifest.mode !== mode) throw new Error('Режим не совпадает с сохранённым экспериментом')
  } else {
    const cases = readJson(PROMPTS)
    const model = values.model ?? DEFAULT_MODEL
    if (!GENERATION_MODELS.includes(model)) throw new Error('Неизвестная модель')
    if (values['server-commit'] && !/^[0-9a-f]{40}$/i.test(values['server-commit'])) {
      throw new Error('--server-commit принимает полный SHA коммита обслуживающей функции')
    }
    manifest = {
      version: 1, mode: dry ? 'plan' : mode, model, createdAt: new Date().toISOString(),
      runnerCodeVersion: gitVersion(), runnerFingerprint: runnerFingerprint(), serverCodeVersion: values['server-commit'] ?? (isMock ? gitVersion() : null),
      plan: buildPlan(cases, values),
    }
  }
  const busyRetries = positive(values['busy-retries'] ?? '0', '--busy-retries', 0)
  if (busyRetries > 12) throw new Error('Не более 12 пауз по 10 секунд при занятости')
  if (values['max-model-calls'] !== undefined) manifest.maxModelCalls = positive(values['max-model-calls'], '--max-model-calls')
  if (dry) {
    console.log(JSON.stringify({
      dryRun: true, model: manifest.model, selected: manifest.plan.map(({ id, case: item }) => ({
        id, group: item.group, title: item.title, characters: item.description.length,
      })),
      plannedFirstPosts: manifest.plan.length, serverAttemptsWithoutBusy: manifest.plan.length * 2,
      conservativeUpperBound: manifest.plan.length * (busyRetries + 1) * MODEL_CALLS_PER_HTTP,
      modelCallBudget: manifest.maxModelCalls ?? null, realRequests: 0,
    }, null, 2))
    return
  }
  if (isLive && !manifest.maxModelCalls) throw new Error('Укажите --max-model-calls для реального прогона')
  if (values['retry-uncertain'] && !values.resume) throw new Error('--retry-uncertain используется с --resume')
  const config = isLive ? credentials(values['credentials-file']) : null
  const target = config ? {
    generateUrl: config.generateUrl, supabaseUrl: config.supabaseUrl, account: hash(config.userId),
  } : null
  mkdirSync(out, { recursive: true, mode: 0o700 })
  mkdirSync('experiments/results', { recursive: true, mode: 0o700 })
  const unlock = takeLock(isLive ? 'experiments/results/.live.lock' : join(out, '.lock'))
  try {
    if (values.resume) {
      const current = readJson(manifestPath)
      if (current.createdAt !== manifest.createdAt || JSON.stringify(current.target) !== JSON.stringify(target)) {
        throw new Error('Адрес функции, Supabase или тестовый аккаунт не совпадают с сохранённым прогоном')
      }
    } else {
      if (existsSync(manifestPath)) throw new Error('Каталог уже содержит эксперимент. Используйте --resume или другой --out')
      manifest.target = target
    }
    saveJson(manifestPath, manifest)
    const transport = config ? liveTransport(config) : (await import('./mock.mjs')).mockTransport(manifest.plan)
    let execution
    try {
      execution = await execute(out, manifest, transport, { retryUncertain: values['retry-uncertain'], busyRetries })
    } finally {
      await writeReport(out)
    }
    console.log(`Отчёт: ${join(out, 'report.md')}`)
    if (isLive) console.log(`Зарезервировано по верхней оценке: ${execution.reserved} / ${manifest.maxModelCalls}`)
    if (execution.reason) {
      console.log(execution.reason)
      process.exitCode = 2
    }
  } finally {
    unlock()
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  try {
    await main(process.argv.slice(2))
  } catch (error) {
    console.error(`Эксперимент: ${error.message}`)
    process.exitCode = 1
  }
}
