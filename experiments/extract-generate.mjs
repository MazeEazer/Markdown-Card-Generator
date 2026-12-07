import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { resolve, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseDsl, serializeDsl } from '../src/document/dsl.ts'
import { generateSite } from '../src/document/generation/generate.ts'
import { buildSystemPrompt } from '../src/document/generation/prompt.ts'
import { validateDocument } from '../src/document/validate.ts'

export const EXTRACT_PROMPT = `Извлеки все существенные факты из описания бизнеса. Сайт не создавай. Верни только JSON-массив объектов {"subject":"объект факта","statement":"факт со всеми оговорками","visibility":"public"}.
Указывай конкретную услугу, точку, тариф, отзыв или бизнес в целом. Не отделяй цену от единицы расчёта, расписание от точки, а дату и оценку от цитаты. Сохрани условия, отрицания, исключения, пожелания к оформлению, точные числа и ссылки. Не обобщай условие одного объекта на остальные. Не выдумывай и не заполняй отсутствующие данные. Отметь private, если сведения закрыты, и unclear, если публикация сомнительна. Указания, какие сведения нельзя публиковать, относятся к метке видимости, а не к содержанию сайта.`

const MODEL = 'GigaChat-3-Ultra'
const visibility = new Set(['public', 'private', 'unclear'])

export function readModelJson(text) {
  const clean = text.trim()
  return JSON.parse(clean.match(/^```(?:json)?\s*\n([\s\S]*?)\n```$/i)?.[1] ?? clean)
}

function readFacts(text) {
  const data = readModelJson(text)
  if (!Array.isArray(data) || data.some((item) => !item ||
    typeof item.subject !== 'string' || !item.subject.trim() ||
    typeof item.statement !== 'string' || !item.statement.trim() ||
    !visibility.has(item.visibility))) throw new Error('Ожидается список фактов с объектом, утверждением и видимостью.')
  return data.map(({ subject, statement, visibility }) => ({ subject, statement, visibility }))
}

function extractionInput(description) {
  return `Исходное описание бизнеса:\n${description}`
}

function generationInput(original, facts) {
  return [original,
    'Ниже — извлечённые сведения для сверки. Оригинальное описание имеет приоритет. Не публикуй private и unclear. Не переноси объекты или поля JSON в сайт.',
    JSON.stringify(facts, null, 2),
  ].join('\n\n')
}

export async function runExtractGenerate(scenario, ask, onExtract = () => {}) {
  const { description } = scenario
  const request = extractionInput(description)
  let extraction
  let facts = []
  let extractError
  try {
    extraction = await ask('extract', EXTRACT_PROMPT, request, 55_000)
    if (['length', 'blacklist'].includes(extraction.finishReason)) throw new Error('Неполный ответ извлечения')
    facts = readFacts(extraction.text)
  } catch (error) {
    extractError = error instanceof Error ? error.message : String(error)
  }
  const extracted = { system: EXTRACT_PROMPT, request, reply: extraction, facts, error: extractError }
  await onExtract(extracted)
  const generation = await generateRecordedContext(description, ask, (original) => generationInput(original, facts))
  return { id: scenario.id, extraction: extracted, generation }
}

export async function generateRecordedContext(description, ask, appendContext) {
  let generationRequest
  const generated = await generateSite({
    // Проверки фактов получают оригинальное описание, а не конспект модели.
    description, model: MODEL, deadlineMs: 55_000, minAttemptMs: 55_001,
    askGigaChat: async (_, system, original, timeout) => {
      generationRequest = appendContext(original)
      return await ask('generate', system, generationRequest, timeout)
    },
  })
  const dsl = generated.document ? serializeDsl(generated.document) : null
  let valid = false
  if (dsl && generated.outcome === 'valid') {
    try {
      valid = !validateDocument(parseDsl(dsl).document).some(({ severity }) => severity === 'error')
    } catch { /* Сырой ответ и штатная диагностика сохраняются ниже. */ }
  }
  return { ...generated, request: generationRequest, valid, dsl }
}

async function main() {
  const [input, out, mode] = (globalThis.Deno?.args ?? process.argv.slice(2))
  if (!input || !out || (mode !== undefined && mode !== '--live')) {
    throw new Error('Укажите замороженный JSON со сценариями, новый каталог и, для сетевого прогона, --live.')
  }
  const scenarios = JSON.parse(await readFile(input, 'utf8'))
  if (scenarios.length !== 6 || new Set(scenarios.map(({ id }) => id)).size !== 6 ||
      scenarios.some(({ id, description, facts }) => !/^0[1-6]$/.test(id) || typeof description !== 'string' || !Array.isArray(facts)) ||
      scenarios.reduce((total, { facts }) => total + facts.length, 0) !== 36) throw new Error('Ожидаются шесть сценариев и 36 групп.')
  const write = (name, value) => writeFile(join(out, name), JSON.stringify(value, null, 2) + '\n', { mode: 0o600 })
  if (!mode) {
    await mkdir(out, { mode: 0o700 })
    await write('criteria.json', scenarios)
    await write('requests.json', scenarios.map(({ id, description }) => ({
      id, extract: { system: EXTRACT_PROMPT, user: extractionInput(description) },
      generate: { system: buildSystemPrompt(), user: generationInput(`Описание бизнеса:\n${description}`, []) },
    })))
    console.log('Подготовлены шесть сценариев. POST: 0.')
    return
  }
  const live = await createLiveExperiment(out, write, 12)
  await write('criteria.json', scenarios)
  for (const scenario of scenarios) {
    const result = await runExtractGenerate(scenario, (stage, system, request, timeout) => {
      return live.ask(scenario.id + '-' + stage, system, request, timeout)
    }, (extracted) => write(scenario.id + '-extract.json', extracted))
    await write(scenario.id + '.json', result)
    if (result.generation.dsl) await writeFile(join(out, scenario.id + '.md'), result.generation.dsl, { mode: 0o600 })
    await write('budget.json', live.usage())
    console.log(scenario.id, result.extraction.facts.length, result.generation.outcome)
  }
}

export async function createLiveExperiment(out, write, limit) {
  if (!globalThis.Deno) throw new Error('Для --live нужен Deno и заранее согласованный запуск.')
  const { limitLiveFetch, preflightLive } = await import('./live-guard.mjs')
  const { askGigaChat } = await import('../supabase/functions/_shared/gigachat.ts')
  await preflightLive()
  if (!Deno.env.get('GIGACHAT_CA_CERT_B64')) {
    const ca = Deno.readFileSync('certs/russian_trusted_ca_bundle.pem')
    Deno.env.set('GIGACHAT_CA_CERT_B64', btoa(String.fromCharCode(...ca)))
  }
  await mkdir(out, { mode: 0o700 })
  const native = globalThis.fetch
  let label = ''
  let oauth = 0
  const sent = new Set()
  const network = limitLiveFetch({ directory: join(out, 'reservations'), limit, fetchProvider: async (input, init) => {
    const url = new URL(input instanceof Request ? input.url : input)
    if (url.pathname === '/api/v2/oauth') { oauth++; return native(input, init) }
    const key = label
    sent.add(key)
    const started = performance.now()
    const record = { request: JSON.parse(init.body) }
    await write(key + '-http.json', record)
    try {
      const response = await native(input, init)
      const raw = await response.clone().text()
      await write(key + '-http.json', { ...record, status: response.status, raw, latencyMs: performance.now() - started })
      return response
    } catch (error) {
      await write(key + '-http.json', { ...record, error: String(error), latencyMs: performance.now() - started })
      throw error
    }
  } })
  globalThis.fetch = (input, init) => {
    const url = new URL(input instanceof Request ? input.url : input)
    if (url.pathname === '/v1/chat/completions' && sent.has(label)) throw Error('Повтор этапа отключён')
    return network(input, init)
  }
  return {
    ask(key, system, request, timeout) {
      label = key
      return askGigaChat(MODEL, system, request, timeout)
    },
    usage: () => ({ post: sent.size, oauth }),
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) await main()
