import { join } from 'node:path'
import { askGigaChat, GIGACHAT_PARAMS } from '../supabase/functions/_shared/gigachat.ts'
import { buildSystemPrompt, DSL_EXAMPLE } from '../src/document/generation/prompt.ts'
import { generateSite } from '../src/document/generation/generate.ts'
import { decodeModelDsl } from '../src/document/generation/decode.ts'
import { serializeDsl } from '../src/document/dsl.ts'
import { validateDocument } from '../src/document/validate.ts'

const [directory] = Deno.args
const file = (name: string) => join(directory, name)
const manifest = JSON.parse(await Deno.readTextFile(file('manifest.json')))
const example = decodeModelDsl(DSL_EXAMPLE)
if (manifest.descriptions.length !== 12 || manifest.model !== 'GigaChat-3-Ultra' ||
    manifest.prompt !== buildSystemPrompt() || GIGACHAT_PARAMS.temperature !== 0.2 || GIGACHAT_PARAMS.max_tokens !== 4_000 ||
    !example.ok || example.document.sections.length !== 11 || validateDocument(example.document).length) {
  throw new Error('Предпроверка промпта, модели или выборки завершилась с ошибкой.')
}
if (!Deno.env.get('GIGACHAT_AUTH_KEY')) throw new Error('Ключ OAuth отсутствует.')
if (!Deno.env.get('GIGACHAT_CA_CERT_B64')) {
  const ca = await Deno.readFile('certs/russian_trusted_ca_bundle.pem')
  Deno.env.set('GIGACHAT_CA_CERT_B64', btoa(String.fromCharCode(...ca)))
}

const http = { oauth: 0, first: 0, technical: 0 }
const limits = { oauth: 2, first: 12, technical: 6 }
const resumeOAuth = Deno.args.includes('--resume-oauth')
if (resumeOAuth) {
  const prior: { phase: string }[] = (await Deno.readTextFile(file('http.ndjson'))).trim().split('\n').map((line) => JSON.parse(line))
  if (prior.length !== 1 || prior[0].phase !== 'oauth') throw new Error('Продолжение допустимо только после одного OAuth без запроса к модели.')
  http.oauth = prior.length
}
const ledger = Deno.openSync(file('http.ndjson'), { write: true, createNew: !resumeOAuth, append: resumeOAuth, mode: 0o600 })
const encoder = new TextEncoder()
const originalFetch = globalThis.fetch
let first = false
let caseId = ''
globalThis.fetch = async (input, init) => {
  const url = new URL(input instanceof Request ? input.url : input).href
  const oauth = url === 'https://ngw.devices.sberbank.ru:9443/api/v2/oauth'
  if (init?.method !== 'POST' || (!oauth && url !== 'https://api.giga.chat/v1/chat/completions')) throw new Error('Внешний маршрут закрыт.')
  const phase = oauth ? 'oauth' : first ? 'first' : 'technical'
  if (http[phase] >= limits[phase]) throw new Error('Исчерпан резерв HTTP.')
  http[phase]++
  if (!oauth) first = false
  ledger.writeSync(encoder.encode(JSON.stringify({ caseId, phase }) + '\n'))
  return originalFetch(input, { ...init, redirect: 'error' })
}

try {
  for (const [index, description] of manifest.descriptions.entries()) {
    caseId = String(index + 1).padStart(2, '0')
    first = true
    let attempt = 0
    const started = Date.now()
    const result = await generateSite({
      description, model: manifest.model, systemPrompt: manifest.prompt,
      deadlineMs: 120_000, requestTimeoutMs: 90_000, minAttemptMs: 20_000,
      askGigaChat: async (model, system, request, timeout) => {
        attempt++
        const reply = await askGigaChat(model, system, request, timeout)
        await Deno.writeTextFile(file(caseId + '-reply-' + attempt + '.json'), JSON.stringify({ request, reply }, null, 2),
          { createNew: true, mode: 0o600 })
        return reply
      },
    })
    const decoded = decodeModelDsl(result.attempts[0]?.reply?.text ?? '')
    const firstValid = decoded.ok && result.attempts[0].reply?.finishReason !== 'length' &&
      !validateDocument(decoded.document).some(({ severity }) => severity === 'error')
    const dsl = result.document ? serializeDsl(result.document) : null
    await Deno.writeTextFile(file(caseId + '-markdown.json'), JSON.stringify({
      description, elapsedMs: Date.now() - started, firstValid, dsl, result,
    }, null, 2) + '\n', { createNew: true, mode: 0o600 })
    console.log(caseId, result.outcome, Boolean(dsl), firstValid)
    if (first) throw new Error('Сервис недоступен до первичного запроса, опыт остановлен.')
  }
} finally {
  ledger.close()
  console.log(JSON.stringify(http))
}
