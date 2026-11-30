import { generateSite, GENERATION_PARAMS, MAX_ATTEMPTS } from '../src/dsl/generate.ts'
import { PIPELINE_VERSION } from '../src/dsl/generation/journal.ts'
import { buildSystemPrompt } from '../src/dsl/prompt.ts'
import { documentSchema } from '../src/dsl/schema/document.ts'
import { API_URL, getToken } from '../supabase/functions/_shared/gigachat.ts'
import { gigachatModel } from '../supabase/functions/_shared/gigachatModel.ts'
import { promptVersion } from '../supabase/functions/_shared/promptVersion.ts'
import { DEADLINE_MS, MIN_ATTEMPT_MS, REQUEST_TIMEOUT_MS } from '../supabase/functions/generate-site/handler.ts'

const modelName = 'GigaChat-3-Ultra'
const [mode, directory] = Deno.args
if (!directory || !['quota', 'dry-run', 'live'].includes(mode)) {
  throw new Error('Укажите quota, dry-run или live и каталог результатов')
}
const path = (name: string) => `${directory}/${name}`

if (mode === 'quota') {
  const token = await getToken('default', AbortSignal.timeout(20_000))
  const headers = { Authorization: `Bearer ${token}`, 'User-Agent': 'md-card' }
  const [balance, models] = await Promise.all(['balance', 'models'].map((endpoint) =>
    fetch(`${API_URL}/${endpoint}`, { headers, signal: AbortSignal.timeout(20_000) }),
  ))
  const checks = {
    checkedAt: new Date().toISOString(),
    modelName,
    balanceStatus: balance.status,
    balance: balance.ok ? await balance.json() : null,
    modelsStatus: models.status,
    modelAvailable: models.ok && (await models.json()).data.some(({ id }: { id: string }) => id === modelName),
  }
  Deno.writeTextFileSync(path('quota.json'), JSON.stringify(checks, null, 2), { mode: 0o600 })
  console.log(JSON.stringify(checks, null, 2))
  Deno.exit()
}

interface Input {
  id: string
  description: string
  business?: null
}

const readInputs = (name: string): Input[] => JSON.parse(Deno.readTextFileSync(path(name)))
const manual = readInputs('manual-inputs.json')
const independent = readInputs('prompt-ab-holdout.json')
const inputs = [...manual, ...independent]
if (manual.length !== 7 || independent.length !== 5 || inputs.some(({ business }) => business)) {
  throw new Error('Ожидаются 7 ручных и 5 независимых описаний без выбранной ниши')
}
const prompts = {
  A: Deno.readTextFileSync(path('system-A.txt')),
  B: Deno.readTextFileSync(path('system-B-proposed.txt')),
}
const hashes = { A: await promptVersion(prompts.A), B: await promptVersion(prompts.B) }
if (prompts.A !== buildSystemPrompt() || hashes.A !== 'e7b15c6da1c6' || hashes.B !== '1311f769acef') {
  throw new Error('Отпечатки промптов не совпадают с согласованным протоколом')
}

const primaryLimit = 48
const callLimit = 96
if (inputs.length * 4 !== primaryLimit || MAX_ATTEMPTS * primaryLimit !== callLimit) {
  throw new Error('Матрица или цикл генерации изменились')
}
const live = mode === 'live'
const generate = gigachatModel(modelName, { busyRetryDelaysMs: [] })
const output = path(live ? 'ab-runs.jsonl' : 'ab-dry-run.jsonl')
Deno.writeTextFileSync(output, '', { createNew: live, mode: 0o600 })
let calls = 0
for (const [index, input] of inputs.entries()) {
  for (let rep = 1; rep <= 2; rep++) {
    const order = (index + rep) % 2 ? ['A', 'B'] as const : ['B', 'A'] as const
    for (const arm of order) {
      const startedAt = new Date().toISOString()
      const start = performance.now()
      let attemptNumber = 0
      const result = await generateSite({
        description: input.description,
        deadlineMs: DEADLINE_MS,
        requestTimeoutMs: REQUEST_TIMEOUT_MS,
        minAttemptMs: MIN_ATTEMPT_MS,
        model: (messages, options) => {
          if (calls === callLimit) throw new Error('Достигнут лимит вызовов')
          calls++
          if (live) return generate([{ role: 'system', content: prompts[arm] }, messages[1]], options)
          return Promise.resolve({
            responseModel: 'offline-stub',
            finishReason: 'stop',
            text: ++attemptNumber === 1 ? '{' : '{"name":"Тест","sections":[]}',
          })
        },
      })
      const { attempts, markdown, outcome } = result
      const strictJson = attempts.map(({ model }) => {
        try {
          return { syntax: true, schema: documentSchema.safeParse(JSON.parse(model.output)).success }
        } catch {
          return { syntax: false, schema: false }
        }
      })
      const row = {
        id: input.id, rep, arm, startedAt, elapsedMs: Math.round(performance.now() - start),
        promptVersion: hashes[arm], pipelineVersion: PIPELINE_VERSION, modelName, params: GENERATION_PARAMS,
        outcome, markdown, strictJson, attempts,
      }
      Deno.writeTextFileSync(output, JSON.stringify(row) + '\n', { append: true })
      console.log(`${input.id} ${rep} ${arm}: ${outcome}, ${calls}/${callLimit}`)
      if (live && (outcome === 'busy' || outcome === 'model-error' || attempts.some((attempt) => attempt.error))) {
        throw new Error('Технический сбой. Результаты записаны, повтор требует проверки бюджета')
      }
    }
  }
}
