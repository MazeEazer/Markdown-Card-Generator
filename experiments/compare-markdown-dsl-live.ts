import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { askGigaChat } from '../supabase/functions/_shared/gigachat.ts'
import { generateSite, ModelNotReachedError, type ChatModel } from '../src/document/generation/generate.ts'
import { buildSystemPrompt, DSL_EXAMPLE } from '../src/document/generation/prompt.ts'
import { decodeModelDsl } from '../src/document/generation/decode.ts'
import { serializeDsl } from '../src/document/dsl.ts'
import { hasMissingPrimary, validateDocument } from '../src/document/validate.ts'

const output = resolve(Deno.args[0])
const file = (name: string) => join(output, name)
const manifest = JSON.parse(await Deno.readTextFile(file('manifest.json')))
const baseline = await import(pathToFileURL(file('baseline.mjs')).href)
if (manifest.descriptions.length !== 12 || manifest.model !== 'GigaChat-3-Ultra' ||
    manifest.prompts.yaml !== baseline.buildSystemPrompt() || manifest.prompts.markdown !== buildSystemPrompt()) {
  throw new Error('Неверная выборка или изменённый промпт.')
}
for (const variable of ['LOG_TOKENS', 'LOG_STREAM']) {
  if ((await Deno.permissions.query({ name: 'env', variable })).state !== 'granted') throw new Error('Предпроверка: нужен доступ к ' + variable)
  Deno.env.delete(variable)
}
const candidateExample = decodeModelDsl(DSL_EXAMPLE)
if (!baseline.decodeModelDsl(':::header\nname: Проверка\n:::').ok || !candidateExample.ok ||
    candidateExample.document.sections.length !== 11 || validateDocument(candidateExample.document).some(({ severity }) => severity === 'error')) {
  throw new Error('Предпроверка: контрольный DSL не прошёл валидацию.')
}
if (!Deno.env.get('GIGACHAT_CA_CERT_B64')) {
  const ca = await Deno.readFile('certs/russian_trusted_ca_bundle.pem')
  Deno.env.set('GIGACHAT_CA_CERT_B64', btoa(String.fromCharCode(...ca)))
}

const askBaseline: ChatModel = async (...args) => {
  try {
    return await askGigaChat(...args)
  } catch (error) {
    if (error instanceof ModelNotReachedError) throw new baseline.ModelNotReachedError(error.message, error.reason)
    throw error
  }
}
const variants = { yaml: baseline, markdown: { generateSite, decodeModelDsl, serializeDsl } }
type Variant = keyof typeof variants
const http = { oauth: 0, first: { yaml: 0, markdown: 0 }, technical: { yaml: 0, markdown: 0 } }
let variant: Variant
let primary: boolean
let caseNumber: number
const originalFetch = globalThis.fetch
const resume = Deno.args.includes('--resume')
if (resume) for (const line of (await Deno.readTextFile(file('http.ndjson'))).trim().split('\n')) {
  const event = JSON.parse(line) as { variant: Variant; phase: 'oauth' | 'first' | 'technical' }
  if (event.phase === 'oauth') http.oauth++
  else http[event.phase][event.variant]++
}
const ledger = Deno.openSync(file('http.ndjson'), { write: true, append: resume, createNew: !resume, mode: 0o600 })
const encoder = new TextEncoder()
globalThis.fetch = async (input, init) => {
  const url = new URL(input instanceof Request ? input.url : input)
  const oauth = url.href === 'https://ngw.devices.sberbank.ru:9443/api/v2/oauth'
  if (init?.method !== 'POST' || (!oauth && url.href !== 'https://api.giga.chat/v1/chat/completions')) throw new Error('Внешний маршрут закрыт.')
  const phase = oauth ? 'oauth' : primary ? 'first' : 'technical'
  if (oauth) {
    if (http.oauth >= 2) throw new Error('Закончился резерв OAuth.')
    http.oauth++
  } else {
    const counts = primary ? http.first : http.technical
    if (counts[variant] >= (primary ? 12 : 5)) throw new Error('Закончился резерв отправок.')
    counts[variant]++
    primary = false
  }
  ledger.writeSync(encoder.encode(JSON.stringify({ case: caseNumber, variant, phase }) + '\n'))
  return originalFetch(input, { ...init, redirect: 'error' })
}

try {
  for (const [index, description] of manifest.descriptions.entries()) {
    caseNumber = index + 1
    const order: Variant[] = index % 2 ? ['markdown', 'yaml'] : ['yaml', 'markdown']
    for (variant of order) {
      if (index < http.first[variant]) continue
      const driver = variants[variant]
      const started = Date.now()
      primary = true
      const result = await driver.generateSite({
        description, model: manifest.model, systemPrompt: manifest.prompts[variant],
        deadlineMs: 120_000, requestTimeoutMs: 90_000, minAttemptMs: 20_000, askGigaChat: variant === 'yaml' ? askBaseline : askGigaChat,
      })
      const decoded = driver.decodeModelDsl(result.attempts[0]?.reply?.text ?? '')
      const firstValid = decoded.ok && result.attempts[0]?.reply?.finishReason !== 'length' &&
        (variant === 'yaml' || !hasMissingPrimary(decoded.document)) &&
        !validateDocument(decoded.document).some(({ severity }) => severity === 'error')
      const dsl = result.document ? driver.serializeDsl(result.document) : null
      const record = { description, elapsedMs: Date.now() - started, firstValid, dsl, result }
      await Deno.writeTextFile(file(String(index + 1).padStart(2, '0') + '-' + variant + '.json'),
        JSON.stringify(record, null, 2) + '\n', { createNew: true, mode: 0o600 })
      console.log(index + 1, variant, result.outcome, result.attempts.length, firstValid)
      if (index >= http.first[variant]) {
        throw new Error('Сервис недоступен до первого запроса к модели. Опыт остановлен.')
      }
    }
  }
} finally {
  ledger.close()
  console.log(JSON.stringify(http))
}
