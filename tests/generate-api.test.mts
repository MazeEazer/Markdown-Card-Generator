import assert from 'node:assert/strict'
import { test } from 'node:test'
import { handleGenerate, type GenerateServices } from '../supabase/functions/generate-site/handler.ts'
import { DEFAULT_MODEL, generateSite, ModelNotReachedError } from '../src/dsl/generation/generate.ts'
import { parseMarkdown } from '../src/dsl/parser.ts'

const description = 'Барбершоп Борода. Стрижка 1500 руб.'
const userId = '11111111-1111-4111-8111-111111111111'
const correctAnswer = JSON.stringify({
  name: 'Борода',
  sections: [{ type: 'services', title: 'Услуги', items: [{ title: 'Стрижка', price: '1500' }] }],
})

const services: GenerateServices = {
  getUserId: async (authorization) => authorization === 'Bearer local-test' ? userId : null,
  siteBelongsToUser: async () => false,
  countRuns: async () => 0,
  insertLogs: async () => {},
  askGigaChat: async () => ({ text: correctAnswer }),
  params: {},
  dailyLimit: 20,
  unlimitedUsers: new Set(),
}

const post = (body: object, bearer = 'local-test', overrides: Partial<GenerateServices> = {}) =>
  handleGenerate(new Request('https://example.invalid/generate-site', {
    method: 'POST',
    headers: { Authorization: `Bearer ${bearer}`, 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  }), { ...services, ...overrides })

test('generate-site возвращает ответ для редактора и записи для журнала Supabase', async () => {
  const logs: Parameters<GenerateServices['insertLogs']>[0] = []
  assert.equal((await post({ description }, 'invalid')).status, 401)
  assert.equal((await post({ description, siteId: userId })).status, 404)
  const response = await post({ description, model: DEFAULT_MODEL }, 'local-test', {
    askGigaChat: async (model) => {
      assert.equal(model, DEFAULT_MODEL)
      return { text: correctAnswer }
    },
    insertLogs: async (rows) => { logs.push(...rows) },
  })
  assert.equal(response.status, 200)
  const reply = await response.json()
  assert.match(reply.runId, /^[0-9a-f-]{36}$/)
  assert.deepEqual(reply, { runId: reply.runId, outcome: 'valid', markdown: reply.markdown, message: null, attempts: 1 })
  assert.deepEqual(parseMarkdown(reply.markdown).sections, [
    { type: 'services', title: 'Услуги', items: [{ title: 'Стрижка', price: '1500' }] },
  ])
  assert.equal(logs.length, 2)
  assert.equal(logs.filter(({ is_final }) => is_final).length, 1)
  assert(logs.every((row) => row.run_id === reply.runId && Array.isArray(row.diagnostics)))
})

test('синтаксис JSON и несоответствие Zod запускают ровно одну попытку исправления', async () => {
  for (const [invalid, code] of [['{', 'json-syntax'], ['{"sections":[]}', 'json-schema']]) {
    const requests: string[] = []
    const logs: Parameters<GenerateServices['insertLogs']>[0] = []
    const response = await post({ description }, 'local-test', {
      askGigaChat: async (_model, prompt, request, timeout) => {
        assert.match(prompt, /JSON Schema:/)
        assert(timeout <= 90_000)
        requests.push(request)
        return { text: requests.length === 1 ? invalid : correctAnswer }
      },
      insertLogs: async (rows) => { logs.push(...rows) },
    })
    assert.deepEqual(requests[0], `Описание бизнеса:\n${description}`)
    assert(requests[1].includes(`Твой ответ:\n${invalid}`))
    const result = await response.json()
    assert.equal(result.outcome, 'valid')
    assert.equal(result.attempts, 2)
    assert.deepEqual(logs.map(({ attempt, stage, is_final }) => [attempt, stage, is_final]), [
      [1, 'model', false], [2, 'model', false], [2, 'autofix', true],
    ])
    assert.equal(logs[0].diagnostics[0].code, code)
  }
  const response = await post({ description }, 'local-test', { askGigaChat: async () => ({ text: '{' }) })
  const result = await response.json()
  assert.equal(result.outcome, 'invalid-json')
  assert.equal(result.attempts, 2)
  assert.equal(result.markdown, null)
})

test('суточный лимит и занятость возвращают разные ответы, учитывается только принятый моделью запрос', async () => {
  const neverAsk = async () => { throw new Error('Вызов модели при исчерпанном лимите') }
  const limit = await post({ description }, 'local-test', { countRuns: async () => 20, askGigaChat: neverAsk })
  assert.equal(limit.status, 429)
  assert.equal((await limit.json()).code, 'limit')

  for (const firstReached of [false, true]) {
    const logs: Parameters<GenerateServices['insertLogs']>[0] = []
    let calls = 0
    const busy = await post({ description }, 'local-test', {
      askGigaChat: async () => {
        if (++calls === 1 && firstReached) return { text: '{' }
        throw new ModelNotReachedError('429', 'busy')
      },
      insertLogs: async (rows) => { logs.push(...rows) },
    })
    assert.equal(busy.status, firstReached ? 200 : 503)
    assert.deepEqual(logs.map(({ reached_model }) => reached_model), firstReached ? [true, false] : [false])
    assert.equal(logs.filter(({ is_final }) => is_final).length, 1)
  }
})

test('повтор ограничен общим дедлайном и минимальным временем на попытку', async () => {
  for (const duration of [80_000, 110_000]) {
    let now = 0
    const timeouts: number[] = []
    const result = await generateSite({
      description, model: DEFAULT_MODEL, deadlineMs: 120_000,
      requestTimeoutMs: 90_000, minAttemptMs: 20_000, now: () => now,
      askGigaChat: async (_model, _prompt, _request, timeout) => {
        timeouts.push(timeout)
        now += duration
        if (timeouts.length === 1) return { text: '{' }
        throw new Error('Timeout')
      },
    })
    assert.equal(result.outcome, 'deadline')
    assert.deepEqual(timeouts, duration === 80_000 ? [90_000, 40_000] : [90_000])
  }
})

test('адаптер GigaChat сохраняет параметры запроса и два повтора при HTTP 429', async (t) => {
  const { askGigaChat } = await import('../supabase/functions/_shared/gigachat.ts')
  const config: Record<string, string> = { GIGACHAT_AUTH_KEY: 'offline-oauth' }
  Object.defineProperty(globalThis, 'Deno', {
    configurable: true, value: { env: { get: (name: string) => config[name] } },
  })
  t.after(() => Reflect.deleteProperty(globalThis, 'Deno'))
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'] })
  let calls = 0
  let tokens = 0
  const pauses = [2000, 4000]
  t.mock.method(globalThis, 'fetch', async (address: string, init: RequestInit) => {
    const url = new URL(address)
    if (url.pathname === '/api/v2/oauth') {
      tokens++
      assert.equal(new Headers(init.headers).get('Authorization'), 'Basic offline-oauth')
      return Response.json({ access_token: 'offline-token', expires_at: 600_000 })
    }
    assert.equal(url.pathname, '/v1/chat/completions')
    assert.equal(new Headers(init.headers).get('Authorization'), 'Bearer offline-token')
    assert.deepEqual(JSON.parse(String(init.body)), {
      model: DEFAULT_MODEL,
      messages: [{ role: 'system', content: 'Промпт' }, { role: 'user', content: description }],
      temperature: 0.2, max_tokens: 4000,
    })
    const delay = pauses[calls++]
    if (delay !== undefined) {
      setImmediate(() => t.mock.timers.tick(delay))
      return Response.json({}, { status: 429 })
    }
    return Response.json({
      choices: [{ message: { content: correctAnswer }, finish_reason: 'stop' }],
      usage: { prompt_tokens: 12, completion_tokens: 34, precached_prompt_tokens: 56 },
      model: DEFAULT_MODEL,
    })
  })
  assert.deepEqual(await askGigaChat(DEFAULT_MODEL, 'Промпт', description, 90_000), {
    text: correctAnswer, finishReason: 'stop', tokensIn: 12, tokensOut: 34, tokensPrecached: 56, responseModel: DEFAULT_MODEL,
  })
  assert.equal(calls, 3)
  assert.equal(tokens, 1)
})
