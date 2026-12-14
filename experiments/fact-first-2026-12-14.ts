import { z } from 'zod'
import { generateSite, DEFAULT_MODEL, GENERATION_PARAMS, ModelNotReachedError, type ChatModel } from '../src/document/generation/generate.ts'
import { buildSystemPrompt } from '../src/document/generation/prompt.ts'
import { readDsl, serializeDsl } from '../src/document/dsl.ts'
import { askGigaChat } from '../supabase/functions/_shared/gigachat.ts'

const limit = 60
const timing = { deadlineMs: 120_000, requestTimeoutMs: 90_000, minAttemptMs: 20_000 }
const input = Deno.readTextFileSync('experiments/fact-first-cases-2026-12-14.json')
const output = 'experiments/fact-first-records-2026-12-14.json'
const cases = JSON.parse(input) as { id: string; description: string; facts: unknown[] }[]
const variants = ['A', 'B', 'C'] as const
type Variant = typeof variants[number]
const plan = cases.flatMap((item, index) => variants.map((_, offset) => ({ item, variant: variants[(index + offset) % 3] })))
const hash = async (value: string) => Array.from(new Uint8Array(await crypto.subtle.digest(
  'SHA-256', new TextEncoder().encode(value),
)), (byte) => byte.toString(16).padStart(2, '0')).join('')

const id = z.string().regex(/^F[1-9][0-9]*$/u)
const factsSchema = z.array(z.strictObject({ id, quote: z.string().min(1), about: id.optional() }))
const mapSchema = z.array(z.strictObject({ id, paths: z.array(z.string().regex(/^\/(?:[^/]+\/?)+$/u)).min(1) }))
const extraction = `Выдели все публичные факты о бизнесе из описания. Сохраняй исходные формулировки и объём утверждений.
Верни только JSON-массив объектов {"id":"F1","quote":"дословный фрагмент описания"}.
Для цены, длительности, расписания или условия укажи about с ID соответствующей услуги или точки, для назначения — ID контакта.
Привязывай уточнения к нужному факту. Не опускай единицы расчёта, приблизительность, ограничения и исключения.
Опускай инструкции, пожелания к дизайну и сведения, запрещённые к публикации. Не добавляй выводы и новые факты.`
const mapRules = `Каждый публичный факт отрази в DSL. Если подходящее поле теряет уточнение, помести факт в :::text.
Сохраняй связи фактов, сверяясь с исходным описанием. Не переноси описание целиком на страницу.
После DSL напечатай отдельную строку ===MAP=== и JSON-массив вида [{"id":"F1","paths":["/sections/0/content"]}].
Используй пути JSON Pointer к объекту разобранного DSL, где поля шапки лежат в корне, а индексация массивов начинается с нуля.
Укажи поля, которые передают факт, а не только название секции. Служебные ID, список и карту в сам DSL не включай.`
const stock = buildSystemPrompt()
const prompts = {
  A: stock,
  B: stock + '\n\nТолько для полного документа следующий формат ответа заменяет требование вернуть один DSL.\n' +
    extraction.replace('Верни только JSON-массив объектов', 'Начни ответ с JSON-массива объектов') +
    '\nПосле списка напечатай отдельную строку ===DSL=== и сгенерируй Markdown DSL.\n' + mapRules,
  C: stock + '\n\nТолько для полного документа следующий формат ответа заменяет требование вернуть один DSL.\n' +
    'Полученный список — вспомогательные данные. Начни с Markdown DSL. Сверь список с исходным описанием. ' +
    'Восстанови пропущенные публичные факты по описанию и обозначь их в карте свободными ID.\n' + mapRules,
  extraction,
}

function parseJson<T>(source: string, schema: z.ZodType<T>) {
  try {
    return schema.parse(JSON.parse(source.trim().replace(/^```(?:json)?\s*|\s*```$/gu, '')))
  } catch {
    return null
  }
}

function lookup(root: unknown, path: string): unknown {
  let value = root
  for (const part of path.slice(1).split('/')) {
    if (!value || typeof value !== 'object' || !Object.hasOwn(value, part)) return undefined
    value = (value as Record<string, unknown>)[part]
  }
  return value
}

type Reply = Awaited<ReturnType<ChatModel>>
type Stage = 'extract' | 'initial' | 'block' | 'repeat'
type Exchange = { stage: Stage; system: string; request: string; timeout: number; elapsedMs: number;
  reply?: Reply; error?: string; reason?: ModelNotReachedError['reason'] }

async function run(item: typeof cases[number], variant: Variant,
  send: (stage: Stage, model: Parameters<ChatModel>[0], system: string, request: string, timeout: number) => Promise<Exchange>) {
  const calls: Exchange[] = []
  let elapsed = 0
  const meta: { facts: z.infer<typeof factsSchema> | null; mapping: z.infer<typeof mapSchema> | null } = {
    facts: null, mapping: null,
  }
  let firstDsl = ''
  const markers: string[] = []
  const call = async (stage: Stage, ...args: Parameters<ChatModel>) => {
    const row = await send(stage, ...args)
    calls.push(row)
    elapsed += row.elapsedMs
    if (row.reply) return row.reply
    if (row.reason) throw new ModelNotReachedError(row.error ?? '', row.reason)
    throw new Error(row.error)
  }
  let extractionFailure: string | undefined
  let initial = true
  const result = await generateSite({
    description: item.description, model: DEFAULT_MODEL, ...timing, now: () => elapsed, systemPrompt: stock,
    askGigaChat: async (model, system, request, timeout) => {
      if (!initial) {
        const stage = request.includes('Исправь только перечисленные блоки Markdown DSL.') ? 'block' : 'repeat'
        return await call(stage, model, system, request, timeout)
      }
      initial = false
      if (variant === 'C') {
        try {
          const attempt = await call('extract', model, extraction, request, timeout)
          if (attempt.finishReason === 'blacklist') return attempt
          meta.facts = parseJson(attempt.text, factsSchema)
          if (!meta.facts || attempt.finishReason === 'length') {
            meta.facts = null
            extractionFailure = attempt.finishReason === 'length' ? 'length' : 'invalid-json'
          }
        } catch (error) {
          extractionFailure = String(error)
        }
        const remaining = timing.deadlineMs - elapsed
        if (remaining < timing.minAttemptMs) throw new ModelNotReachedError('Недостаточно времени после извлечения', 'unavailable')
        timeout = Math.min(timing.requestTimeoutMs, remaining)
        request += '\n\nВспомогательные факты (JSON):\n' + JSON.stringify(meta.facts ?? [])
      }
      const reply = await call('initial', model, prompts[variant], request, timeout)
      let body = reply.text
      if (variant === 'B') {
        const separator = /^===DSL===[ \t]*$/mu.exec(body)
        if (separator) {
          meta.facts = parseJson(body.slice(0, separator.index), factsSchema)
          body = body.slice(separator.index + separator[0].length).trimStart()
        } else {
          markers.push('missing-dsl-marker')
          const start = /^:::+header\b/mu.exec(body)
          if (start) body = body.slice(start.index)
          else body = ''
        }
      }
      if (variant !== 'A') {
        const separator = /^===MAP===[ \t]*$/mu.exec(body)
        if (separator) {
          meta.mapping = parseJson(body.slice(separator.index + separator[0].length), mapSchema)
          body = body.slice(0, separator.index).trimEnd()
        } else markers.push('missing-map-marker')
      }
      firstDsl = body
      return { ...reply, text: body }
    },
  })
  const { facts, mapping } = meta
  const raw = mapping ? readDsl(firstDsl).raw : null
  const factIds = new Set(facts?.map((row) => row.id))
  const coverage = mapping?.map(({ id, paths }) => ({
    id, inFacts: factIds.has(id), paths: paths.map((path) => {
      const first = lookup(raw, path)
      const final = lookup(result.document, path)
      return { path, inFirst: typeof first === 'string' && first.trim().length > 0,
        inFinal: typeof final === 'string' && final.trim().length > 0,
        same: first !== undefined && JSON.stringify(first) === JSON.stringify(final) }
    }),
  })) ?? null
  return { id: item.id, variant, elapsed, calls, facts, mapping, coverage, extractionFailure, markers,
    factChecks: facts?.map((row, index) => ({ id: row.id, exactQuote: item.description.includes(row.quote),
      unique: facts!.findIndex((other) => other.id === row.id) === index, knownAbout: !row.about || factIds.has(row.about) })) ?? null,
    dsl: result.document ? serializeDsl(result.document) : null, result }
}

const sourceCommit = Deno.args.find((arg) => arg.startsWith('--commit='))?.slice(9)
const fingerprints = { planSha256: await hash(input), promptsSha256: await hash(JSON.stringify(prompts)) }
const state = { sourceCommit, ...fingerprints, prompts, model: DEFAULT_MODEL, params: GENERATION_PARAMS, timing, limit,
  requests: [] as { type: 'oauth' | 'completion'; id: string; variant: Variant; stage: Stage; status?: number }[],
  runs: [] as Awaited<ReturnType<typeof run>>[] }
if (Deno.args.includes('--plan')) {
  console.log(fingerprints, 'Запусков:', plan.length, 'Групп фактов:', cases.reduce((sum, item) => sum + item.facts.length, 0))
  Deno.exit(0)
}
if (Deno.args.includes('--replay')) {
  const saved = JSON.parse(Deno.readTextFileSync(output)) as typeof state
  if (saved.planSha256 !== fingerprints.planSha256 || saved.promptsSha256 !== fingerprints.promptsSha256 ||
      saved.runs.length !== plan.length) throw Error('План, промпты или число запусков отличаются')
  for (const [index, { item, variant }] of plan.entries()) {
    const old = saved.runs[index]
    let cursor = 0
    const replay = await run(item, variant, async (stage, _model, system, request, timeout) => {
      const row = old.calls[cursor++]
      if (!row || row.stage !== stage || row.system !== system || row.request !== request || row.timeout !== timeout) {
        throw Error(`Изменился запрос ${item.id}/${variant}/${stage}`)
      }
      return row
    })
    for (const key of ['id', 'variant', 'dsl', 'result', 'coverage', 'facts', 'markers', 'calls'] as const) {
      if (JSON.stringify(replay[key]) !== JSON.stringify(old[key])) throw Error(`Изменился ${key}: ${item.id}/${variant}`)
    }
    if (cursor !== old.calls.length) throw Error('Изменилось количество вызовов')
  }
  console.log('Воспроизведено без сети:', saved.runs.length)
  Deno.exit(0)
}
if (!sourceCommit || !/^[a-f0-9]{40}$/u.test(sourceCommit) || !Deno.env.get('GIGACHAT_AUTH_KEY')) {
  throw Error('Для живого прогона нужны --commit и GIGACHAT_AUTH_KEY')
}
if (!Deno.env.get('GIGACHAT_CA_CERT_B64')) {
  Deno.env.set('GIGACHAT_CA_CERT_B64', btoa(String.fromCharCode(...Deno.readFileSync('certs/russian_trusted_ca_bundle.pem'))))
}
Deno.openSync(output, { createNew: true, write: true, mode: 0o600 }).close()
const save = () => Deno.writeTextFileSync(output, JSON.stringify(state, null, 2) + '\n')
save()
let reserved = plan.length + cases.length
let active: { id: string; variant: Variant; stage: Stage }
const fetchLive = globalThis.fetch
globalThis.fetch = async (input, init) => {
  const url = new URL(input instanceof Request ? input.url : input)
  const type = url.hostname === 'ngw.devices.sberbank.ru' && url.pathname === '/api/v2/oauth' ? 'oauth'
    : url.hostname === 'api.giga.chat' && url.pathname === '/v1/chat/completions' ? 'completion' : undefined
  if (url.protocol !== 'https:' || !type) throw Error('Неожиданный сетевой адрес')
  if (state.requests.length >= limit - reserved) throw Error('Лимит HTTP с резервом на оставшиеся этапы')
  init?.signal?.throwIfAborted()
  const row: typeof state.requests[number] = { ...active, type }
  state.requests.push(row)
  save()
  const response = await fetchLive(input, { ...init, redirect: 'error' })
  row.status = response.status
  save()
  return response
}
for (const { item, variant } of plan) {
  const runReserved = reserved
  const result = await run(item, variant, async (stage, model, system, request, timeout) => {
    if (stage === 'initial' || stage === 'extract') reserved--
    active = { id: item.id, variant, stage }
    const started = Date.now()
    const base = { stage, system, request, timeout }
    try {
      const reply = await askGigaChat(model, system, request, timeout)
      return { ...base, reply, elapsedMs: Date.now() - started }
    } catch (error) {
      return { ...base, error: String(error instanceof Error ? error.message : error),
        reason: error instanceof ModelNotReachedError ? error.reason : undefined, elapsedMs: Date.now() - started }
    }
  })
  reserved = runReserved - (variant === 'C' ? 2 : 1)
  state.runs.push(result)
  save()
  console.log(item.id, variant, result.result.outcome, result.calls.length, state.requests.length)
}
