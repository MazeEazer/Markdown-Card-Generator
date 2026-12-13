// @ts-nocheck
// deno run --allow-read --allow-write --allow-env --allow-net \
//   --config supabase/functions/generate-site/deno.json --env-file=... \
//   experiments/radical-live.ts <current|improved|baseline> <cases.json> <out-dir> <max-calls> [baselineDir]
// Запускает реальную генерацию с выбранным системным промптом и сохраняет каждый ответ модели.
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { askGigaChat } from '../supabase/functions/_shared/gigachat.ts'
import { generateSite, ModelNotReachedError, type ChatModel } from '../src/document/generation/generate.ts'
import { buildSystemPrompt } from '../src/document/generation/prompt.ts'
import { serializeDsl } from '../src/document/dsl.ts'

type Case = { id: string; title: string; description: string; group?: string }
type Variant = 'current' | 'improved' | 'baseline'

const [variantArg, casesPath, outDir, limitArg, baselineArg] = Deno.args
if (!variantArg || !casesPath || !outDir || !limitArg) throw new Error('Нужны variant, cases, out, max-calls')
const variant = variantArg as Variant
if (variant === 'baseline' && !baselineArg) throw new Error('Для baseline укажите каталог снимка исходного коммита')
const limit = Number(limitArg)
const cases = JSON.parse(Deno.readTextFileSync(casesPath)) as Case[]

if (!Deno.env.get('GIGACHAT_CA_CERT_B64')) {
  const ca = Deno.readFileSync('certs/russian_trusted_ca_bundle.pem')
  Deno.env.set('GIGACHAT_CA_CERT_B64', btoa(String.fromCharCode(...ca)))
}

const base = buildSystemPrompt()
const systemPrompt = variant === 'improved'
  ? (await import('./radical-prompts.ts')).improvedPrompt
  : base
const module = variant === 'baseline'
  ? await import(pathToFileURL(resolve(baselineArg ?? '', 'src/document/generation/generate.ts')).href)
  : { generateSite, ModelNotReachedError }
const generate = module.generateSite
const digest = async (text: string) => Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',
  new TextEncoder().encode(text))), (byte) => byte.toString(16).padStart(2, '0')).join('').slice(0, 12)

let calls = 0
const ask: ChatModel = (model, system, request, timeoutMs) => {
  if (calls >= limit) throw new module.ModelNotReachedError('Предел запросов эксперимента исчерпан', 'unavailable')
  calls++
  return askGigaChat(model, system, request, timeoutMs)
}

Deno.mkdirSync(`${outDir}/${variant}`, { recursive: true })
const promptVersion = await digest(systemPrompt)
Deno.writeTextFileSync(`${outDir}/${variant}/prompt.txt`, systemPrompt)
Deno.writeTextFileSync(`${outDir}/${variant}/prompt-version.txt`, promptVersion + '\n')

const kind = (request: string) => request.includes('Исправь только перечисленные блоки') ? 'block'
  : request.includes('Твой ответ:') ? 'retry' : 'first'

for (const item of cases) {
  const file = `${outDir}/${variant}/${item.id}.json`
  try {
    if (Deno.statSync(file).isFile) continue
  } catch (error) {
    if (!(error instanceof Deno.errors.NotFound)) throw error
  }
  const result = await generate({
    description: item.description, model: 'GigaChat-3-Ultra', askGigaChat: ask,
    deadlineMs: 180_000, requestTimeoutMs: 120_000, minAttemptMs: 20_000, systemPrompt,
  })
  const record = {
    id: item.id, title: item.title, group: item.group ?? 'main', description: item.description,
    promptVariant: variant, promptVersion,
    outcome: result.outcome, failureReason: result.failureReason ?? null,
    dsl: result.document ? serializeDsl(result.document) : null,
    attempts: result.attempts.map((attempt) => ({
      kind: kind(attempt.request), request: attempt.request, latencyMs: attempt.latencyMs,
      reachedModel: attempt.reachedModel, error: attempt.error ?? null,
      reply: attempt.reply ? {
        text: attempt.reply.text, finishReason: attempt.reply.finishReason ?? null,
        tokensIn: attempt.reply.tokensIn ?? null, tokensOut: attempt.reply.tokensOut ?? null,
      } : null,
      decodeDiagnostics: attempt.decodeDiagnostics ?? [],
      documentDsl: attempt.document ? serializeDsl(attempt.document.value) : null,
      fixedCodes: attempt.document?.fixedCodes ?? [],
    })),
  }
  Deno.writeTextFileSync(file, JSON.stringify(record, null, 2) + '\n', { mode: 0o600 })
  console.log(`${variant} ${item.id}: ${result.outcome} (${result.attempts.length} запросов)`)
}
console.log(`Всего запросов: ${calls}`)
