import assert from 'node:assert/strict'
import { test } from 'node:test'
import { handleGenerate, type GenerateServices } from '../supabase/functions/generate-site/handler.ts'
import { namesForeignCurrency } from '../src/document/domain/price.ts'
import { DEFAULT_MODEL, generateSite, ModelNotReachedError } from '../src/document/generation/generate.ts'
import { stampGenerationRun } from '../src/document/generation/journal.ts'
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

function checkDraft(document: unknown) {
  return documentSchema.parse(typeof document === 'string' ? parseDsl(document).document : document)
}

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
  const runs: Parameters<GenerateServices['insertLogs']>[0][] = []
  assert.equal((await post({ description }, 'invalid')).status, 401)
  assert.equal((await post({ description, siteId: userId })).status, 404)
  const response = await post({ description, model: DEFAULT_MODEL }, 'local-test', {
    askGigaChat: async (model) => {
      assert.equal(model, DEFAULT_MODEL)
      return { text: correctAnswer }
    },
    insertLogs: async (run) => { runs.push(run) },
  })
  assert.equal(response.status, 200)
  const reply = await response.json()
  assert.match(reply.runId, /^[0-9a-f-]{36}$/)
  assert.deepEqual(reply, { runId: reply.runId, outcome: 'success', dsl: reply.dsl, message: null, attempts: 1 })
  assert.deepEqual(checkDraft(reply.dsl).sections, [
    { type: 'services', title: 'Услуги', items: [{ title: 'Стрижка', price: '1500' }] },
  ])
  assert.equal(runs.length, 1)
  const [run] = runs
  const logs = run.attempts
  assert.equal(logs.length, 2)
  assert.equal(logs.filter(({ is_final }) => is_final).length, 1)
  assert.equal(run.run_id, reply.runId)
  assert.equal(run.pipeline_version, 'mdcard-markdown-dsl-recovery')
  assert(logs.every((stage) => Array.isArray(stage.diagnostics)))
  const createdAt = '2026-12-08T10:00:00Z'
  const { attempts, charged_at, created_at } = stampGenerationRun(run, createdAt)
  assert.equal(created_at, createdAt)
  assert.equal(charged_at, createdAt)
  assert.deepEqual(attempts, logs)
  assert.equal(stampGenerationRun({ ...run, attempts: logs.map((stage) => ({ ...stage, reached_model: false })) }, createdAt).charged_at, null)
})

test('сверка контактов применяется только на выходе API и сохраняет сырой ответ', async () => {
  const raw = modelDsl({
    ...answer,
    sections: [...answer.sections, { type: 'contacts', title: 'Контакты', phone: '+7 900 123-45-67', website: 'https://unsupplied.example.org' }],
    links: [{ label: 'Сайт', url: '#' }, { label: 'Работы', url: 'https://example.org/works' }],
  })
  const prompt = description + ' Телефон 8 (900) 123-45-67. Работы https://example.org/works.'
  const runs: Parameters<GenerateServices['insertLogs']>[0][] = []
  const response = await post({ description: prompt }, 'local-test', {
    askGigaChat: async () => ({ text: raw }),
    insertLogs: async (run) => { runs.push(run) },
  })
  assert.equal(response.status, 200)
  const reply = await response.json()
  assert.equal(reply.outcome, 'success')
  assert.equal(reply.attempts, 1)
  const checked = checkDraft(reply.dsl)
  assert.deepEqual(checked.sections.find(({ type }) => type === 'contacts'), {
    type: 'contacts', title: 'Контакты', phone: '+7 900 123-45-67',
  })
  assert.deepEqual(checked.links?.map(({ url }) => url), ['https://example.org/works'])
  const [run] = runs
  assert.equal(run.params.selected_attempt, 1)
  assert.equal(run.attempts[0].output, raw)
  const final = run.attempts.find(({ is_final }) => is_final)
  assert.equal(final?.output, reply.dsl)
  assert.deepEqual(final?.diagnostics.map(({ field }) => field), ['sections[1].website', 'links[0]'])
  assert.equal(checkDraft(raw).sections.find(({ type }) => type === 'contacts')?.website, 'https://unsupplied.example.org')
})

test('синтаксис DSL и несоответствие Zod запускают ровно одну попытку исправления', async () => {
  for (const [invalid, code] of [['{', 'dsl-syntax'], [':::header\nБез имени\n:::', 'dsl-schema']]) {
    const requests: string[] = []
    const runs: Parameters<GenerateServices['insertLogs']>[0][] = []
    const response = await post({ description }, 'local-test', {
      askGigaChat: async (_model, prompt, request, timeout) => {
        assert.match(prompt, /Синтаксис Markdown DSL:/)
        assert(timeout <= 90_000)
        requests.push(request)
        return { text: requests.length === 1 ? invalid : correctAnswer }
      },
      insertLogs: async (run) => { runs.push(run) },
    })
    assert.deepEqual(requests[0], `Описание бизнеса:\n${description}`)
    assert(requests[1].includes(`Твой ответ:\n${invalid}`))
    const result = await response.json()
    assert.equal(result.outcome, 'success')
    assert.equal(result.attempts, 2)
    const logs = runs[0].attempts
    assert.deepEqual(logs.map(({ attempt, stage, is_final }) => [attempt, stage, is_final]), [
      [1, 'model', false], [2, 'model', false], [2, 'autofix', true],
    ])
    assert.equal(logs[0].diagnostics[0].code, code)
  }
  const response = await post({ description }, 'local-test', { askGigaChat: async () => ({ text: '{' }) })
  const result = await response.json()
  assert.equal(result.outcome, 'error')
  assert.equal(result.failureReason, 'invalid-dsl')
  assert.equal(result.attempts, 2)
  assert.equal(result.dsl, null)
})

test('иностранная валюта в описании даёт ошибку без запроса к модели', async () => {
  const runs: Parameters<GenerateServices['insertLogs']>[0][] = []
  let calls = 0
  const response = await post({ description: 'Ремонт велосипедов. Цена 100 долларов.' }, 'local-test', {
    askGigaChat: async () => { calls++; return { text: correctAnswer } },
    insertLogs: async (run) => { runs.push(run) },
  })
  const result = await response.json()
  assert.equal(calls, 0)
  assert.equal(result.outcome, 'error')
  assert.equal(result.failureReason, 'unsupported-currency')
  assert.match(result.message, /рубл/u)
  assert.equal(result.dsl, null)
  const [run] = runs
  const logs = run.attempts
  assert.equal(logs.length, 1)
  assert.equal(logs[0].stage, 'model')
  assert.equal(logs[0].is_final, true)
  assert.equal(logs[0].reached_model, false)
  assert.equal(run.params.failure_reason, 'unsupported-currency')
  // «тг» — это Telegram, а не тенге; рубли и символы без суммы не блокируются.
  assert.equal(namesForeignCurrency('Пишите в тг @master'), false)
  assert.equal(namesForeignCurrency('Стрижка 1500 рублей'), false)
  assert.equal(namesForeignCurrency('Цена 50 €'), true)
})

test('доллар в исходном коде и долларовая цена различаются', () => {
  for (const description of [
    'Пример: `Привет, ${user.name}`.',
    'В JavaScript используйте $(selector), $store и символ $.',
    'Пример: `версия 2${suffix}`. ',
    'Курс стоит 12000 ₽. Пример: `Привет, ${user.name}`.',
    'Стрижка 1500 рублей',
    'Пишите в тг @master',
  ]) assert.equal(namesForeignCurrency(description), false, description)

  for (const description of [
    'Курс стоит $1200.', 'Цена $ 50.', 'Цена 50$.', 'Цена 50 $.',
    'Курс стоит $1,200.50.', 'Цена 50 долларов.', 'Цена 50 USD.',
    'Цена 50 €.', 'Цена 50 EUR.', 'Цена 500 тенге.', 'Цена ₸500.',
    'Цена 300 гривны.', 'Цена 40 белорусских рублей.',
    'В России 12000 ₽, за рубежом $120.',
  ]) assert.equal(namesForeignCurrency(description), true, description)
})

test('после двух ответов черновик получает нейтральное имя', async () => {
  const runs: Parameters<GenerateServices['insertLogs']>[0][] = []
  const invalid = ':::header\nБез имени\n:::'
  const response = await post({ description }, 'local-test', {
    askGigaChat: async () => ({ text: invalid }),
    insertLogs: async (run) => { runs.push(run) },
  })
  const result = await response.json()
  assert.equal(result.outcome, 'recovered')
  assert.equal(result.failureReason, 'invalid-dsl')
  assert.equal(result.attempts, 2)
  assert.equal(checkDraft(result.dsl).name, 'Новый сайт')
  assert.equal(checkDraft(result.dsl).title, 'Без имени')
  const [run] = runs
  const logs = run.attempts
  assert.deepEqual(logs.map(({ stage, is_final }) => [stage, is_final]), [['model', false], ['model', false], ['autofix', true]])
  assert.equal(run.params.failure_reason, 'invalid-dsl')
})

test('обрезанный ответ восстанавливается, а сбой модели даёт ошибку', async () => {
  const cases: { reason: string; reply: () => Promise<{ text: string; finishReason?: string }>; calls: number }[] = [
    { reason: 'length', reply: async () => ({ text: correctAnswer, finishReason: 'length' }), calls: 1 },
    { reason: 'model-error', reply: async () => { throw new ModelNotReachedError('Недоступно', 'unavailable') }, calls: 1 },
  ]
  for (const { reason, reply, calls } of cases) {
    let actualCalls = 0
    const result = await (await post({ description }, 'local-test', {
      askGigaChat: async () => { actualCalls++; return reply() },
    })).json()
    assert.equal(actualCalls, calls, reason)
    assert.equal(result.outcome, reason === 'length' ? 'recovered' : 'error', reason)
    assert.equal(result.failureReason, reason)
    assert.equal(result.dsl, reason === 'length' ? correctAnswer : null)
  }

  const blocked = await (await post({ description }, 'local-test', {
    askGigaChat: async () => ({ text: correctAnswer, finishReason: 'blacklist' }),
  })).json()
  assert.equal(blocked.outcome, 'error')
  assert.equal(blocked.failureReason, 'refused')
  assert.equal(blocked.dsl, null)
  assert.equal(blocked.attempts, 1)
})

test('успешный повтор принимается, а при сбое сохраняется первая пригодная попытка', async () => {
  const first = modelDsl({ ...structuredClone(answer), accent: 'unknown' })
  let calls = 0
  const generated = await generateSite({
    description, model: DEFAULT_MODEL, deadlineMs: 120_000,
    askGigaChat: async () => ({ text: ++calls === 1 ? first : correctAnswer }),
  })
  assert.equal(generated.outcome, 'success')
  assert.equal(generated.attempts.length, 2)
  assert.equal(generated.attempts[0].reply?.text, first)
  assert.deepEqual(generated.document?.sections, answer.sections)

  let failedCalls = 0
  const failed = await generateSite({
    description, model: DEFAULT_MODEL, deadlineMs: 120_000,
    askGigaChat: async () => ({ text: ++failedCalls === 1 ? first : '{' }),
  })
  assert.equal(failed.outcome, 'recovered')
  assert.equal(failed.failureReason, 'invalid-dsl')
  assert.deepEqual(failed.document, answer)

  let shorterCalls = 0
  const shorter = await generateSite({
    description, model: DEFAULT_MODEL, deadlineMs: 120_000,
    askGigaChat: async () => ({ text: ++shorterCalls === 1 ? first : ':::header\n# Борода\n:::' }),
  })
  assert.equal(shorter.outcome, 'success')
  assert.deepEqual(shorter.document, { name: 'Борода', sections: [] })
})

test('журнал сохраняет оба ответа модели и итоговый DSL второй попытки', async () => {
  const first = modelDsl({ ...structuredClone(answer), accent: 'unknown' })
  let calls = 0
  const runs: Parameters<GenerateServices['insertLogs']>[0][] = []
  const response = await post({ description }, 'local-test', {
    askGigaChat: async () => ({ text: ++calls === 1 ? first : correctAnswer }),
    insertLogs: async (run) => { runs.push(run) },
  })
  const result = await response.json()
  assert.equal(result.outcome, 'success')
  const logs = runs[0].attempts
  assert.deepEqual(logs.map(({ stage, output, is_final }) => [stage, output, is_final]), [
    ['model', first, false],
    ['model', correctAnswer, false],
    ['autofix', result.dsl, true],
  ])
  assert.equal(logs[0].diagnostics[0].code, 'dsl-schema')
  assert.equal(logs[1].diagnostics.length, 0)
})

test('нейтральное имя сохраняет восстановленные секции', async () => {
  const result = await (await post({ description }, 'local-test', { askGigaChat: async () => ({
    text: ':::header\n:::\n:::services[Услуги]\n| Название | Цена |\n| --- | --- |\n| Стрижка | 1500 |\n:::',
  }) })).json()
  assert.equal(result.outcome, 'recovered')
  assert.equal(result.failureReason, 'invalid-dsl')
  assert.equal(result.attempts, 2)
  assert.equal(checkDraft(result.dsl).name, 'Новый сайт')
  assert.equal(checkDraft(result.dsl).sections[0].items[0].title, 'Стрижка')
})

test('обрезанный ответ сохраняет закрытые секции', async () => {
  const runs: Parameters<GenerateServices['insertLogs']>[0][] = []
  const result = await (await post({ description }, 'local-test', {
    askGigaChat: async () => ({ text: correctAnswer + '\n:::services[Незаконченный раздел]\n| Название |', finishReason: 'length' }),
    insertLogs: async (run) => { runs.push(run) },
  })).json()
  assert.equal(result.outcome, 'recovered')
  assert.equal(result.failureReason, 'length')
  assert.equal(result.attempts, 1)
  assert.equal(result.dsl, correctAnswer)
  assert.equal(result.diagnostics, undefined)
  assert(runs[0].attempts.find(a => a.is_final)?.diagnostics.some(({ code }) => code === 'recovery-syntax'))
})

test('точечный ремонт заменяет повреждённую таблицу текстом и сохраняет исправные секции', async () => {
  const header = ':::header\n# Борода\n:::'
  const about = ':::text[О нас]\nРаботаем с 2010 года.\n:::'
  const broken = ':::table[Цены]\n| Услуга | Цена |\n| --- | --- |\n| Стрижка |\n:::'
  const replies = [[header, about, broken].join('\n\n'), ':::text[Цены]\nСтрижка — 1500 руб.\n:::']
  const result = await generateSite({
    description, model: DEFAULT_MODEL, deadlineMs: 120_000,
    askGigaChat: async () => ({ text: replies.shift()! }),
  })
  assert.equal(result.outcome, 'recovered')
  assert.equal(result.failureReason, 'invalid-document')
  assert.deepEqual(result.document?.sections, [
    { type: 'text', title: 'О нас', content: 'Работаем с 2010 года.' },
    { type: 'text', title: 'Цены', content: 'Стрижка — 1500 руб.' },
  ])
  assert(result.fixedCodes.includes('section-downgraded'))
})

test('журнал отличает отклонённую и обрезанную точечные замены от успешной', async () => {
  const invalid = ':::header\n# Борода\n:::\n\n:::contacts[Контакты]\nТело недопустимо.\n:::'
  const replies = [
    { text: invalid },
    { text: ':::contacts[Контакты]\nТело недопустимо.\n:::' },
    { text: ':::contacts[Контакты]', finishReason: 'length' as const },
    { text: correctAnswer },
  ]
  const runs: Parameters<GenerateServices['insertLogs']>[0][] = []
  const response = await post({ description }, 'local-test', {
    askGigaChat: async () => replies.shift()!,
    insertLogs: async (run) => { runs.push(run) },
  })
  assert.equal(response.status, 200)
  assert.equal((await response.json()).attempts, 4)
  const model = runs[0].attempts.filter(({ stage }) => stage === 'model')
  assert.deepEqual(model.slice(1, 3).map(({ errors_count, diagnostics }) => [
    errors_count, diagnostics.map(({ code }) => code),
  ]), [[1, ['block-repair-rejected']], [1, ['block-repair-truncated']]])
})

test('закрытый адрес не фильтруется после ответа модели', async () => {
  const leak = ':::header\n# Мастер\n:::\n\n:::text[Адрес]\nКазань, ул. Тихая, 7\n:::\n\n' +
    ':::services[Услуги]\n| Название | Цена |\n| --- | --- |\n| Стрижка | 1500 |\n:::'
  let calls = 0
  const response = await post({ description: 'Мастер. Домашний адрес: ул. Тихая, 7. Адрес не публиковать. Стрижка 1500 руб.' }, 'local-test', {
    askGigaChat: async () => { calls++; return { text: leak } },
  })
  const result = await response.json()
  assert.equal(calls, 1)
  assert.equal(result.outcome, 'success')
  assert.match(result.dsl, /ул\. Тихая, 7/)
})

test('публичный телефон в правильном формате проходит без нормализации', async () => {
  const text = ':::header\n# Сайт\n:::\n\n:::contacts[Контакты]{phone="+7 900 123-45-67"}\n:::\n\n' +
    ':::services[Услуги]\n| Название | Цена |\n| --- | --- |\n| Стрижка | 1500 |\n:::'
  let calls = 0
  const result = await generateSite({
    description: 'Публичный телефон: +7 900 123-45-67. Стрижка 1500 руб.', model: DEFAULT_MODEL, deadlineMs: 120_000,
    askGigaChat: async () => { calls++; return { text } },
  })
  assert.equal(calls, 1)
  assert.equal(result.outcome, 'success')
  assert.equal(result.document?.sections.find(({ type }) => type === 'contacts')?.phone, '+7 900 123-45-67')
})

test('суточный лимит и занятость возвращают разные ответы, учитывается только принятый моделью запрос', async () => {
  const neverAsk = async () => { throw new Error('Вызов модели при исчерпанном лимите') }
  const limit = await post({ description }, 'local-test', { countRuns: async () => 20, askGigaChat: neverAsk })
  assert.equal(limit.status, 429)
  assert.equal((await limit.json()).code, 'limit')

  for (const firstReached of [false, true]) {
    const runs: Parameters<GenerateServices['insertLogs']>[0][] = []
    let calls = 0
    const busy = await post({ description }, 'local-test', {
      askGigaChat: async () => {
        if (++calls === 1 && firstReached) return { text: '{' }
        throw new ModelNotReachedError('429', 'busy')
      },
      insertLogs: async (run) => { runs.push(run) },
    })
    assert.equal(busy.status, firstReached ? 200 : 503)
    const logs = runs[0].attempts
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
    assert.equal(result.outcome, 'error')
    assert.equal(result.failureReason, 'deadline')
    assert.equal(result.document, null)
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

test('восстановление удаляет только повреждённое поле и элемент вложенного списка', async () => {
  const runs: Parameters<GenerateServices['insertLogs']>[0][] = []
  const raw = ':::header\n# Лингва\n:::\n\n:::contacts[Контакты]{email="lingva@example.org" fax="+7 925 111-22-33"}\n:::\n\n' +
    ':::cards[Занятия]\n::card[Групповое занятие]\n> 1200\n\n::card[]\n> 2800\n\n::card[Индивидуальное занятие]{unknown="true"}\n:::'
  const result = await (await post({ description: 'Языковой центр. Почта lingva@example.org.' }, 'local-test', {
    askGigaChat: async () => ({ text: raw }),
    insertLogs: async (run) => { runs.push(run) },
  })).json()
  assert.equal(result.outcome, 'recovered')
  const document = checkDraft(result.dsl)
  assert.deepEqual(document.sections[0], { type: 'contacts', title: 'Контакты', email: 'lingva@example.org' })
  assert.deepEqual(document.sections[1], { type: 'cards', title: 'Занятия', items: [
    { title: 'Групповое занятие', description: '1200' },
    { title: 'Индивидуальное занятие' },
  ] })
  assert.deepEqual(runs[0].attempts.find(a => a.is_final)?.diagnostics.filter(({ code }) => code === 'recovery-loss').map(({ field }) => field), [
    'sections[0].fax', 'sections[1].items[2].unknown', 'sections[1].items[1]',
  ])
})
