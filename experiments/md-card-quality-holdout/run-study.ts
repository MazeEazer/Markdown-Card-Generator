import { generateSite, GENERATION_PARAMS, type ChatModel } from '../../src/document/generation/generate.ts'
import { checkModelDsl } from '../../src/document/generation/decode.ts'
import { serializeDsl } from '../../src/document/dsl.ts'
import { verifyGeneratedHeader } from '../../supabase/functions/generate-site/contactProvenance.ts'
import { askGigaChat } from '../../supabase/functions/_shared/gigachat.ts'

const here = new URL('./', import.meta.url)
const read = (file: string) => Deno.readTextFile(new URL(file, here))
const write = (file: string, value: string) => Deno.writeTextFile(new URL(file, here), value)
const json = (file: string, value: unknown) => write(file, JSON.stringify(value, null, 2) + '\n')
const sha = async (value: string) => Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value))),
  byte => byte.toString(16).padStart(2, '0')).join('')
const protocol = JSON.parse(await read('protocol.json'))
const prompts = {
  v16: await read('../md-card-v16-amenities/prompt-v16.md'),
  v17: await read('prompt-v17.md'),
}
if (Deno.args[0] !== 'run-frozen-series') throw Error('Требуется явный запуск зафиксированной серии')
for (const [version, prompt] of Object.entries(prompts)) {
  if (await sha(prompt) !== protocol.prompts[version].sha256) throw Error('Изменён промпт')
}
for (const entry of protocol.cases) {
  if (await sha(entry.description) !== entry.input_sha256) throw Error('Изменено описание')
}
if (protocol.model !== 'GigaChat-3-Ultra' || protocol.cases.length * 2 > 16 ||
    protocol.temperature !== GENERATION_PARAMS.temperature || protocol.max_tokens !== GENERATION_PARAMS.maxTokens) throw Error('Изменены параметры')
await Deno.writeTextFile(new URL('series-start.json', here), JSON.stringify({ at: new Date().toISOString(), protocolSha: await sha(await read('protocol.json')) }), { createNew: true })

if (!Deno.env.get('GIGACHAT_CA_CERT_B64')) {
  const ca = await Deno.readFile(new URL('../../certs/russian_trusted_ca_bundle.pem', here))
  Deno.env.set('GIGACHAT_CA_CERT_B64', btoa(String.fromCharCode(...ca)))
}
const nativeFetch = globalThis.fetch
let physicalCalls = 0
let target = ''
globalThis.fetch = async (input, init) => {
  const url = new URL(input instanceof Request ? input.url : input)
  if (url.pathname !== '/v1/chat/completions') return nativeFetch(input, init)
  if (++physicalCalls > Math.min(80, protocol.physical_chat_budget)) throw Error('Исчерпан бюджет Chat API')
  const prefix = target + '/chat-' + physicalCalls
  await write(prefix + '-request.json', String(init?.body))
  const started = Date.now()
  try {
    const response = await nativeFetch(input, init)
    await json(prefix + '-http.json', { status: response.status, headersMs: Date.now() - started })
    return response
  } catch (error) {
    await json(prefix + '-http.json', { error: String(error), ms: Date.now() - started })
    throw error
  }
}

for (const [i, entry] of protocol.cases.entries()) {
  const order = i % 2 ? ['v17', 'v16'] as const : ['v16', 'v17'] as const
  for (const version of order) {
    if (physicalCalls >= protocol.physical_chat_budget) break
    target = entry.id + '/' + version
    await Deno.mkdir(new URL(target + '/', here), { recursive: true })
    await write(target + '/description.md', entry.description)
    const start = Date.now()
    const before = physicalCalls
    console.log(target, 'begin')
    const attempts: Array<{ request: string; timeout: number; reply?: Awaited<ReturnType<ChatModel>>; error?: string; ms: number }> = []
    const result = await generateSite({
      description: entry.description, model: protocol.model, systemPrompt: prompts[version],
      deadlineMs: protocol.deadline_ms, requestTimeoutMs: protocol.timeout_ms, minAttemptMs: protocol.min_attempt_ms,
      askGigaChat: async (model, prompt, request, timeout) => {
        const call = Date.now()
        let attempt: typeof attempts[number]
        try {
          const reply = await askGigaChat(model, prompt, request, timeout)
          attempt = { request, timeout, reply, ms: Date.now() - call }
          return reply
        } catch (error) {
          attempt = { request, timeout, error: String(error), ms: Date.now() - call }
          throw error
        } finally {
          attempts.push(attempt!)
          await json(target + '/calls.json', attempts)
        }
      },
    })
    await json(target + '/result.json', { ...result, physicalCalls: physicalCalls - before, elapsedMs: Date.now() - start })
    if (result.outcome !== 'error') {
      const proposed = verifyGeneratedHeader(result.document, entry.description)
      const checked = checkModelDsl(serializeDsl(proposed.document))
      if (!checked.ok) throw Error('Фильтр нарушил DSL')
      await write(target + '/without.md', serializeDsl(result.document))
      await write(target + '/with.md', serializeDsl(checked.document))
      await json(target + '/contact-audit.json', { removed: proposed.diagnostics, finalDiagnostics: checked.diagnostics })
    }
    console.log(target, result.outcome, attempts.length, physicalCalls - before, Date.now() - start)
  }
}
await json('series-end.json', { at: new Date().toISOString(), physicalCalls })
