// Исторический скрипт старой архитектуры: использует удалённые cleanDocument,
// recoverDocument и validateGeneratedStructure. В текущей ветке не запускается;
// воспроизводится из отдельного checkout коммита a64a2fa.
import { askGigaChat } from '../supabase/functions/_shared/gigachat.ts'
import { limitLiveFetch, preflightLive } from './live-guard.mjs'
import { buildSystemPrompt } from '../src/document/generation/prompt.ts'
import { buildRepairRequest, decodeModelDsl, DRAFT_NAME, recoverDocument } from '../src/document/generation/decode.ts'
import { cleanDocument } from '../src/document/generation/cleanDocument.ts'
import { documentSchema, type DocumentJson } from '../src/document/schema/document.ts'
import { validateDocument, validateGeneratedStructure, validateSection } from '../src/document/validate.ts'
import { normalizeRating } from '../src/document/domain/rating.ts'
import { parseDsl, serializeDsl } from '../src/document/dsl.ts'

type Config = { id: string; temperature: number; format: 'dsl-current' | 'dsl-simplified' | 'plain-markdown' }
type Case = { id: string; title: string; description: string; mustKeep: string[]; mustNotInvent: string[] }
const payload = JSON.parse(Deno.readTextFileSync(Deno.args[0])) as { out: string; cases: Case[]; budget: number; model: string }
const { out, cases, budget, model } = payload
const configs: Config[] = [
  { id: 'dsl_current_t02', temperature: 0.2, format: 'dsl-current' },
  { id: 'dsl_current_t05', temperature: 0.5, format: 'dsl-current' },
  { id: 'dsl_current_t08', temperature: 0.8, format: 'dsl-current' },
  { id: 'plain_markdown_t02', temperature: 0.2, format: 'plain-markdown' },
  { id: 'dsl_simplified_t02', temperature: 0.2, format: 'dsl-simplified' },
]

await preflightLive()
if (!Deno.env.get('GIGACHAT_CA_CERT_B64')) {
  const ca = Deno.readFileSync('certs/russian_trusted_ca_bundle.pem')
  Deno.env.set('GIGACHAT_CA_CERT_B64', btoa(String.fromCharCode(...ca)))
}
await Deno.mkdir(out, { recursive: true, mode: 0o700 })
const path = (name: string) => out + '/' + name
const write = (name: string, data: unknown) => Deno.writeTextFileSync(path(name), JSON.stringify(data, null, 2) + '\n', { mode: 0o600 })
const exists = (name: string) => { try { return Deno.statSync(path(name)).isFile } catch (error) { if (error instanceof Deno.errors.NotFound) return false; throw error } }

let current = 'init'
let forcedTemp = 0.2
const sent = new Set<string>()
let oauth = 0
const nativeFetch = globalThis.fetch
const network = limitLiveFetch({ directory: path('reservations'), limit: budget, fetchProvider: async (input: RequestInfo | URL, init?: RequestInit) => {
  const url = new URL(input instanceof Request ? input.url : String(input))
  if (url.pathname === '/api/v2/oauth') { oauth++; return nativeFetch(input, init) }
  if (url.pathname !== '/v1/chat/completions') throw new Error('Запрещён маршрут: ' + url.pathname)
  const body = JSON.parse(String(init?.body ?? '{}'))
  body.temperature = forcedTemp
  body.max_tokens = 4000
  const nextInit = { ...init, body: JSON.stringify(body) }
  const record: Record<string, unknown> = { id: current, temperature: forcedTemp, request: body }
  sent.add(current + '#' + sent.size)
  write('http-' + current + '-' + Date.now() + '.json', record)
  const started = performance.now()
  try {
    const response = await nativeFetch(input, nextInit)
    const raw = await response.clone().text()
    write('http-last.json', { ...record, status: response.status, raw, latencyMs: Math.round(performance.now() - started) })
    return response
  } catch (error) {
    write('http-last.json', { ...record, error: String(error), latencyMs: Math.round(performance.now() - started) })
    throw error
  }
}})
globalThis.fetch = network as typeof fetch

const simplifiedDslPrompt = `Создай русскоязычный сайт-визитку в формате Markdown DSL. Ответь только DSL без пояснений и общей ограды.

Обязательные правила:
- Начни с :::header. Внутри укажи name и только подтверждённые поля: title, theme, accent, city, address, phone, contacts (YAML). Закрой строкой :::.
- Дальше добавляй только нужные секции. Все директивы закрывай строкой :::.
- Используй простые формы:
  - :::text[Заголовок] ... ::: для обычного текста.
  - :::services[Услуги] таблица GFM со столбцами Название | Цена | Длительность | Описание.
  - :::table[Заголовок] обычная GFM-таблица.
  - :::hours[Расписание] маркированный список.
  - :::cards, :::reviews, :::accordion, :::amenities — YAML с title и items.
  - :::map[Как добраться]{address="..."} или :::map[Как добраться] с пустым телом.
  - :::contacts[Контакты] с пустым телом.
- Бери факты только из описания. Не выдумывай услуги, цены, скидки, отзывы, удобства, адреса, контакты, ссылки, сроки.
- Сохраняй цены, длительность, расписание, ограничения, отрицания и формулировки условий дословно по смыслу. Публичный адрес/контакты — только если они даны. Личный адрес для переписки не публикуй.
- Для портфолио/проектов используй cards с url из описания.
- Если данных мало, сделай короткий корректный сайт.`

const plainMarkdownPrompt = `Создай привлекательный русскоязычный сайт-визитку в обычном Markdown. Ответь только Markdown без YAML-шапки, без директив ::: и без JSON.

Требования:
- Начни с # Название, затем короткий абзац о деятельности.
- Используй понятные разделы ## и списки/таблицы.
- Сохрани все подтверждённые факты: услуги, цены, единицы, длительность, расписание, публичный адрес, контакты, удобства, портфолио/проекты и ссылки, ограничения и отрицания.
- Не выдумывай факты. Не публикуй личный адрес для переписки.
- Структуру и оформление выбери сам.`

function systemFor(config: Config): string {
  if (config.format === 'dsl-current') return buildSystemPrompt()
  if (config.format === 'dsl-simplified') return simplifiedDslPrompt
  return plainMarkdownPrompt
}

function prepareDocument(document: DocumentJson, description: string, fixedCodes: string[], recovering = false) {
  cleanDocument(document, description, fixedCodes, !recovering)
  if (recovering) {
    document.sections = document.sections.filter((section) => {
      const valid = !validateSection(section).some(({ severity }) => severity === 'error')
      if (!valid) fixedCodes.push('recovery-section-invalid')
      return valid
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
  return { value: document, diagnostics, fixedCodes }
}

const emptyDraft = prepareDocument(documentSchema.parse({ name: DRAFT_NAME, sections: [] }), '', [])
function fallback(reason: string, attempts: unknown[], best: any, systemPrompt: string) {
  return { outcome: best ? 'recovered' : 'draft', failureReason: reason, systemPrompt, attempts, document: best?.document.value ?? emptyDraft.value, recovery: best ?? null }
}

async function runDsl(config: Config, item: Case) {
  const systemPrompt = systemFor(config)
  const attempts: any[] = []
  let request = `Описание бизнеса:\n${item.description}`
  let best: any = null
  let bestScore = 0
  const consider = (raw: unknown) => {
    const recovered = recoverDocument(raw, item.description)
    if (!recovered) return
    const document = prepareDocument(recovered, item.description, [], true)
    if (JSON.stringify(recovered) === JSON.stringify(emptyDraft.value) || document.diagnostics.some(({ severity }) => severity === 'error')) return
    const score = 1 + Number(recovered.name !== DRAFT_NAME) + Number(Boolean(recovered.phone)) + recovered.sections.reduce((total, section) => {
      if ('items' in section) return total + section.items.reduce((fields, row) => fields + Object.keys(row).length, 0)
      if (section.type === 'table') return total + section.rows.length
      if (section.type === 'hours') return total + section.lines.length
      return total + 1
    }, 0)
    if (score > bestScore) { best = { attempt: attempts.length, document }; bestScore = score }
  }
  for (let attempt = 1; attempt <= 2; attempt++) {
    current = `${config.id}__${item.id}__a${attempt}`
    const started = performance.now()
    let reply: any
    try {
      reply = await askGigaChat(model as any, systemPrompt, request, 55_000)
    } catch (error) {
      attempts.push({ attempt, request, latencyMs: Math.round(performance.now() - started), error: String(error) })
      return fallback('model-error', attempts, best, systemPrompt)
    }
    const entry: any = { attempt, request, latencyMs: Math.round(performance.now() - started), reply }
    attempts.push(entry)
    if (reply.finishReason === 'blacklist') return { outcome: 'blacklist', systemPrompt, attempts, document: null }
    const decoded = decodeModelDsl(reply.text, item.description, reply.finishReason)
    entry.decodeDiagnostics = decoded.diagnostics
    entry.fixedCodes = decoded.ok ? decoded.fixedCodes : []
    if (!decoded.ok) {
      consider(decoded.raw)
      if (attempt === 2) return fallback(reply.finishReason === 'length' ? 'length' : 'invalid-dsl', attempts, best, systemPrompt)
      request = buildRepairRequest(item.description, decoded.source, decoded.diagnostics)
      continue
    }
    if (reply.finishReason === 'length') { consider(decoded.raw); return fallback('length', attempts, best, systemPrompt) }
    const prepared = prepareDocument(decoded.document, item.description, decoded.fixedCodes)
    entry.documentDiagnostics = prepared.diagnostics
    if (prepared.diagnostics.some(({ severity }) => severity === 'error')) {
      consider(decoded.raw)
      if (attempt === 2) return fallback('invalid-document', attempts, best, systemPrompt)
      request = buildRepairRequest(item.description, serializeDsl(decoded.document), prepared.diagnostics)
      continue
    }
    return { outcome: 'valid', systemPrompt, attempts, document: prepared.value }
  }
  return fallback('invalid-dsl', attempts, best, systemPrompt)
}

async function runPlain(config: Config, item: Case) {
  const systemPrompt = systemFor(config)
  current = `${config.id}__${item.id}__a1`
  const request = `Описание бизнеса:\n${item.description}`
  const started = performance.now()
  try {
    const reply = await askGigaChat(model as any, systemPrompt, request, 55_000)
    return { outcome: reply.finishReason === 'blacklist' ? 'blacklist' : 'plain', systemPrompt, attempts: [{ attempt: 1, request, latencyMs: Math.round(performance.now() - started), reply }], document: null }
  } catch (error) {
    return { outcome: 'error', systemPrompt, attempts: [{ attempt: 1, request, latencyMs: Math.round(performance.now() - started), error: String(error) }], document: null }
  }
}

let stopped = ''
outer: for (const config of configs) {
  for (const item of cases) {
    const name = `${config.id}__${item.id}.json`
    if (exists(name)) { console.log('skip', name); continue }
    forcedTemp = config.temperature
    let result: any
    try {
      result = config.format === 'plain-markdown' ? await runPlain(config, item) : await runDsl(config, item)
    } catch (error) {
      const msg = String(error)
      result = { outcome: 'error', error: msg, attempts: [] }
      if (msg.includes('Достигнут жёсткий предел POST')) { stopped = msg; write('budget.json', { completions: sent.size, oauth, budget, stopped }); console.log('stopped', msg); break outer }
    }
    const dsl = result.document ? serializeDsl(result.document) : null
    let roundTripOk: boolean | null = null
    let roundTripError: string | null = null
    if (dsl) {
      try { parseDsl(dsl); roundTripOk = true } catch (e) { roundTripOk = false; roundTripError = String(e) }
    }
    write(name, { config, case: item, ...result, dsl, roundTripOk, roundTripError })
    write('budget.json', { completions: sent.size, oauth, budget, remainingApprox: budget - sent.size, stopped })
    console.log(name, result.outcome, result.attempts?.length ?? 0)
  }
}
console.log('done', { completions: sent.size, oauth, stopped })
