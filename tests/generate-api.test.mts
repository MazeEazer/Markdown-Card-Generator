import assert from 'node:assert/strict'
import { test } from 'node:test'
import { handleGenerate, type GenerateServices } from '../supabase/functions/generate-site/handler.ts'
import { DEFAULT_MODEL, generateSite, ModelNotReachedError } from '../src/document/generation/generate.ts'
import { generationRun } from '../src/document/generation/journal.ts'
import { parseDsl, serializeDsl } from '../src/document/dsl.ts'
import { documentSchema } from '../src/document/schema/document.ts'

const description = 'Барбершоп Борода. Стрижка 1500 руб.'
const userId = '11111111-1111-4111-8111-111111111111'
const answer = {
  name: 'Борода',
  sections: [{ type: 'services', title: 'Услуги', items: [{ title: 'Стрижка', price: '1500' }] }],
}
function modelDsl(document: unknown) {
  return serializeDsl(document as Parameters<typeof serializeDsl>[0])
}
const correctAnswer = modelDsl(answer)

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
  assert.deepEqual(reply, { runId: reply.runId, outcome: 'valid', dsl: reply.dsl, message: null, attempts: 1 })
  assert.deepEqual(checkDraft(reply.dsl).sections, [
    { type: 'services', title: 'Услуги', items: [{ title: 'Стрижка', price: '1500' }] },
  ])
  assert.equal(logs.length, 2)
  assert.equal(logs.filter(({ is_final }) => is_final).length, 1)
  assert(logs.every((row) => row.run_id === reply.runId && Array.isArray(row.diagnostics)))
  const createdAt = '2026-12-08T10:00:00Z'
  const { attempts, charged_at, created_at, ...metadata } = generationRun(logs, createdAt)
  assert.equal(created_at, createdAt)
  assert.equal(charged_at, createdAt)
  assert.deepEqual(attempts.map((stage) => ({ ...metadata, ...stage })), logs)
  assert.equal(generationRun(logs.map((row) => ({ ...row, reached_model: false })), createdAt).charged_at, null)
})

test('синтаксис DSL и несоответствие Zod запускают ровно одну попытку исправления', async () => {
  for (const [invalid, code] of [['{', 'dsl-syntax'], [':::header\ntitle: Без имени\n:::', 'dsl-schema']]) {
    const requests: string[] = []
    const logs: Parameters<GenerateServices['insertLogs']>[0] = []
    const response = await post({ description }, 'local-test', {
      askGigaChat: async (_model, prompt, request, timeout) => {
        assert.match(prompt, /Синтаксис Markdown DSL:/)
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
  assert.equal(result.outcome, 'draft')
  assert.equal(result.failureReason, 'invalid-dsl')
  assert.equal(result.attempts, 2)
  assert.deepEqual(checkDraft(result.dsl), { name: 'Черновик сайта', sections: [] })
})

test('удобства без подтверждения удаляются, исходный ответ остаётся валидным', async () => {
  const model = parseDsl(correctAnswer).document as unknown as { name: string; sections: Record<string, unknown>[] }
  model.sections.push(
    { type: 'amenities', title: 'Удобства', items: [{ key: 'shower', text: 'Душ' }, { key: 'wifi' }] },
    { type: 'amenities', title: 'Другие удобства', items: [{ key: 'equipment', text: 'Коврики бесплатно' }] },
  )
  const raw = modelDsl(model)
  const logs: Parameters<GenerateServices['insertLogs']>[0] = []
  let calls = 0
  const response = await post({ description: description + ' Есть Wi-Fi.' }, 'local-test', {
    askGigaChat: async () => { calls++; return { text: raw } },
    insertLogs: async (rows) => { logs.push(...rows) },
  })
  const result = await response.json()
  assert.equal(result.outcome, 'valid')
  assert.equal(calls, 1)
  assert.deepEqual(checkDraft(result.dsl).sections, [
    model.sections[0], { type: 'amenities', title: 'Удобства', items: [{ key: 'wifi' }] },
  ])
  assert.equal(logs[0].output, raw)
  assert.deepEqual(logs[0].diagnostics, [])
  assert.equal(logs[1].is_final, true)
  assert.equal(logs[1].errors_count, 0)
  assert.deepEqual(logs[1].fixed_codes, ['ungrounded-amenity', 'ungrounded-amenity', 'empty-block'])
})

function checkDraft(document: unknown) {
  return documentSchema.parse(typeof document === 'string' ? parseDsl(document).document : document)
}

test('после второй ошибки схемы сохраняются поля, секции и элементы, прошедшие проверку', async () => {
  const input = {
    name: 'Борода', accent: 'unknown',
    sections: [
      { type: 'services', title: 'Услуги', items: [{ title: 'Стрижка', price: '1500', duration: 60 }, { price: '2000' }] },
      { type: 'amenities', title: 'Удобства', items: [
        { key: 'wifi' }, { key: 'laptop', text: 'Можно работать с ноутбуком' },
      ] },
      { type: 'unknown', content: 'Розетки в зале' },
      { type: 'unknown', content: 'Есть парковка' },
    ],
  }
  const logs: Parameters<GenerateServices['insertLogs']>[0] = []
  const response = await post({
    description: description + ' Есть Wi-Fi. Можно работать с ноутбуком. Розетки в зале.',
  }, 'local-test', {
    askGigaChat: async () => ({ text: modelDsl(input) }),
    insertLogs: async (rows) => { logs.push(...rows) },
  })
  const result = await response.json()
  assert.equal(result.outcome, 'recovered')
  assert.equal(result.failureReason, 'invalid-dsl')
  assert.equal(result.attempts, 2)
  assert.match(result.message, /восстановлен частично/)
  const draft = checkDraft(result.dsl)
  assert.equal(draft.name, 'Борода')
  assert.equal(draft.theme, undefined)
  assert.equal(draft.contacts, undefined)
  assert.deepEqual(draft.sections.find(({ type }) => type === 'services'), {
    type: 'services', title: 'Услуги', items: [{ title: 'Стрижка', price: '1500' }],
  })
  assert.deepEqual(draft.sections.find(({ type }) => type === 'amenities'), {
    type: 'amenities', title: 'Удобства', items: [
      { key: 'wifi' }, { key: 'laptop', text: 'Можно работать с ноутбуком' },
    ],
  })
  assert.deepEqual(draft.sections.filter(({ type }) => type === 'text').map(({ content }) => content),
    ['Розетки в зале'])
  assert.deepEqual(logs.map(({ stage, is_final }) => [stage, is_final]),
    [['model', false], ['autofix', true], ['model', false]])
  assert(logs.every((row) => row.outcome === 'recovered' && row.params.failure_reason === 'invalid-dsl'))
  assert.equal(logs[2].diagnostics[0].code, 'dsl-schema')
  assert.equal(logs[1].output, result.dsl)
})

test('обрезка, сбой модели, чужая валюта и приватные данные дают пустой черновик', async () => {
  const partial = { name: 'Борода', sections: [{ type: 'text', title: 'Обо мне', content: 'Домашний адрес: Лесная, 17' }] }
  const cases: { reason: string; input: string; askGigaChat: GenerateServices['askGigaChat'] }[] = [
    { reason: 'length', input: description, askGigaChat: async () => ({ text: '{"name":', finishReason: 'length' }) },
    { reason: 'model-error', input: description, askGigaChat: async () => { throw new ModelNotReachedError('Недоступно', 'unavailable') } },
    { reason: 'unsupported-currency', input: 'Ремонт велосипедов. Цена 100 долларов.', askGigaChat: services.askGigaChat },
    { reason: 'invalid-dsl', input: 'Мастер. Домашний адрес: Лесная, 17. Не публиковать адрес.',
      askGigaChat: async () => ({ text: modelDsl({ ...partial, accent: 'unknown' }) }) },
  ]
  for (const { reason, input, askGigaChat } of cases) {
    const logs: Parameters<GenerateServices['insertLogs']>[0] = []
    const response = await post({ description: input }, 'local-test', { askGigaChat, insertLogs: async (rows) => { logs.push(...rows) } })
    const result = await response.json()
    assert.equal(result.outcome, 'draft', reason)
    assert.equal(result.failureReason, reason)
    assert.match(result.message, /черновик/)
    assert.deepEqual(checkDraft(result.dsl), { name: 'Черновик сайта', sections: [] })
    const final = logs.find(({ is_final }) => is_final)
    assert.equal(final?.params.failure_reason, reason)
    assert.equal(final?.stage, 'model')
    assert(logs.every((row) => row.stage === 'model' || row.reached_model))
    if (reason === 'model-error') assert.equal(final?.reached_model, false)
  }
})

test('первая попытка сохраняется, если повтор не даёт более полезного результата', async () => {
  const first = modelDsl({ ...structuredClone(answer), accent: 'unknown' })
  const richer = modelDsl({ ...answer, accent: 'unknown', sections: [
    { type: 'services', title: 'Услуги', items: [{ title: 'Стрижка', price: '1500' }, { title: 'Борода' }] },
  ] })
  for (const [retry, outcome, reason, source] of [
    ['broken', 'recovered', 'invalid-dsl', 1],
    ['weaker', 'recovered', 'invalid-dsl', 1],
    ['richer', 'recovered', 'invalid-dsl', 2],
    ['timeout', 'recovered', 'deadline', 1],
    ['error', 'recovered', 'model-error', 1],
    ['blacklist', 'blacklist', undefined, null],
  ] as const) {
    let calls = 0
    let now = 0
    const generated = await generateSite({
      description, model: DEFAULT_MODEL, deadlineMs: 120_000, now: () => now,
      askGigaChat: async () => {
        if (++calls === 1) return { text: first }
        if (retry === 'error') throw new ModelNotReachedError('Недоступно', 'unavailable')
        if (retry === 'timeout') {
          now = 120_000
          throw new Error('Время ожидания истекло')
        }
        if (retry === 'blacklist') return { text: '', finishReason: 'blacklist' }
        return { text: retry === 'richer' ? richer : retry === 'weaker' ? ':::header\nname: Мастер\naccent: unknown\n:::' : '{' }
      },
    })
    assert.equal(calls, 2, retry)
    assert.equal(generated.outcome, outcome, retry)
    assert.equal(generated.failureReason, reason, retry)
    assert.equal(generated.recovery?.attempt ?? null, source, retry)
    assert.equal(generated.attempts[0].reply?.text, first)
    assert.equal(generated.attempts[0].decodeDiagnostics?.[0].code, 'dsl-schema')
    if (source) assert.equal(checkDraft(generated.document!).sections[0].type, 'services')
    else assert.equal(generated.document, null)
  }
})

test('журнал раздельно сохраняет оба ответа и фактически выданный DSL первой попытки', async () => {
  const first = modelDsl({ ...structuredClone(answer), accent: 'unknown' })
  let calls = 0
  const logs: Parameters<GenerateServices['insertLogs']>[0] = []
  const response = await post({ description }, 'local-test', {
    askGigaChat: async () => ({ text: ++calls === 1 ? first : '{' }),
    insertLogs: async (rows) => { logs.push(...rows) },
  })
  const result = await response.json()
  assert.equal(result.outcome, 'recovered')
  assert.equal(result.failureReason, 'invalid-dsl')
  assert.deepEqual(logs.map(({ attempt, stage, output, is_final }) => [attempt, stage, output, is_final]), [
    [1, 'model', first, false], [1, 'autofix', result.dsl, true], [2, 'model', '{', false],
  ])
  assert.deepEqual(logs.filter(({ stage }) => stage === 'model').map(({ diagnostics }) => diagnostics[0].code), ['dsl-schema', 'dsl-syntax'])
  assert.equal(logs[1].params.failure_reason, 'invalid-dsl')
  assert.equal(new Set(logs.filter(({ reached_model }) => reached_model).map(({ run_id }) => run_id)).size, 1)
})

test('при отсутствии обязательной шапки восстанавливается секция, а фильтр модели остаётся блокирующим', async () => {
  const result = await (await post({ description }, 'local-test', { askGigaChat: async () => ({
    text: ':::header\nname: null\n:::\n:::services\ntitle: Услуги\nitems:\n  - title: Стрижка\n    price: "1500"\n:::',
  }) })).json()
  assert.equal(result.outcome, 'recovered')
  const document = checkDraft(result.dsl)
  assert.equal(document.name, 'Черновик сайта')
  assert.equal(document.sections[0].type, 'services')

  const blocked = await (await post({ description }, 'local-test', {
    askGigaChat: async () => ({ text: correctAnswer, finishReason: 'blacklist' }),
  })).json()
  assert.equal(blocked.outcome, 'blacklist')
  assert.equal(blocked.dsl, null)
  assert.equal(blocked.attempts, 1)
})

test('закрытые секции сохраняются, когда генерация обрезана в следующем блоке', async () => {
  for (const suffix of ['', '\n:::services\ntitle: Незаконченный раздел\nitems:']) {
    const result = await (await post({ description }, 'local-test', {
      askGigaChat: async () => ({ text: correctAnswer + suffix, finishReason: 'length' }),
    })).json()
    assert.equal(result.outcome, 'recovered')
    assert.equal(result.failureReason, 'length')
    assert.equal(result.attempts, suffix ? 2 : 1)
    assert.equal(checkDraft(result.dsl).name, 'Борода')
    assert.deepEqual(checkDraft(result.dsl).sections, answer.sections)
  }
})

test('ошибка одной таблицы сохраняет корректные секции и текст повреждённого блока', async () => {
  const model = parseDsl(correctAnswer).document as unknown as { name: string; sections: Record<string, unknown>[] }
  model.sections.push({ type: 'table', title: 'Цены', headers: ['Цена'], rows: [['1500', 'лишняя ячейка']] })
  const result = await (await post({ description }, 'local-test', { askGigaChat: async () => ({ text: modelDsl(model) }) })).json()
  assert.equal(result.outcome, 'recovered')
  assert.equal(result.failureReason, 'invalid-document')
  const draft = checkDraft(result.dsl)
  assert.deepEqual(draft.sections[0], model.sections[0])
  assert.deepEqual(draft.sections[1], {
    type: 'text', title: 'Цены', content: '| Цена |\n| --- |\n| 1500 | лишняя ячейка |',
  })

  // Повреждённая шапка не даёт точечно ремонтировать секции — срабатывает полный повтор.
  const invalidHeader = { ...model, accent: 'unknown' }
  const retried = await (await post({ description }, 'local-test', { askGigaChat: async () => ({ text: modelDsl(invalidHeader) }) })).json()
  assert.equal(retried.outcome, 'recovered')
  assert.equal(retried.failureReason, 'invalid-dsl')
  assert.deepEqual(checkDraft(retried.dsl).sections, model.sections.slice(0, 1))
})

test('закрытый адрес и неоднозначные контакты не попадают в черновик с публичными услугами', async () => {
  const model = parseDsl(correctAnswer).document as unknown as { name: string; sections: Record<string, unknown>[] }
  const scenarios = [
    'Домашний адрес: ул. Лесная, 17. Адрес не публиковать.',
    'Телефон +7 900 123-45-67. Оставьте номер между нами.',
    'Публичный телефон: +7 900 123-45-67. Номер оставьте у себя.',
    'Мой номер +7 900 123-45-67 пригодится для связи со мной вне сайта.',
    'Почта ivan@example.com. Это для вас, в карточке не нужна.',
    'Телефон +7 900 123-45-67.',
  ]
  for (const note of scenarios) {
    const text = modelDsl({
      ...model, accent: 'unknown', phone: '+79001234567', address: 'ул. Лесная, 17',
      contacts: { email: 'ivan@example.com' },
      sections: [...model.sections, { type: 'text', title: 'Связь', content: note }],
    })
    const result = await (await post({ description: description + ' ' + note }, 'local-test', {
      askGigaChat: async () => ({ text }),
    })).json()
    assert.equal(result.outcome, 'recovered', note)
    assert.deepEqual(checkDraft(result.dsl), { name: 'Черновик сайта', sections: model.sections }, note)
    assert.doesNotMatch(result.dsl, /Лесная|123-45|ivan@example/u, note)
  }
})

test('однозначно помеченный для сайта телефон проходит обычную проверку контактов', async () => {
  const response = await post({ description: 'Публичный телефон: +7 900 123-45-67.' }, 'local-test', {
    askGigaChat: async () => ({ text: ':::header\nname: Сайт\nphone: +79001234567 Иван\naccent: unknown\n:::' }),
  })
  const result = await response.json()
  assert.equal(result.outcome, 'recovered')
  assert.equal(checkDraft(result.dsl).phone, '+7 900 123-45-67')
  assert.doesNotMatch(result.dsl, /Иван/u)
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
    assert.equal(result.outcome, 'draft')
    assert.equal(result.failureReason, 'deadline')
    checkDraft(result.document!)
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
