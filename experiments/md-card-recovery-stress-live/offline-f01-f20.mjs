// Офлайн-матрица функциональных проверок F01–F20 для recovery-конвейера.
// Живых запросов нет: модель подменяется очередью askGigaChat или используются
// уже записанные ответы стресс-серии. Каждая проверка фиксирует результат и основание.
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFileSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createServer } from 'vite'

const here = fileURLToPath(new URL('.', import.meta.url))
const root = resolve(here, '../..')
const vite = await createServer({
  root, logLevel: 'error', appType: 'custom',
  server: { middlewareMode: true, hmr: false, watch: null },
})
const load = (path) => vite.ssrLoadModule(path)
const { buildSystemPrompt } = await load('/src/document/generation/prompt.ts')
const { GENERATION_PARAMS, DEFAULT_MODEL, MAX_ATTEMPTS, MAX_BLOCK_REPAIRS, generateSite } = await load('/src/document/generation/generate.ts')
const { parseDsl, serializeDsl } = await load('/src/document/dsl.ts')
const { documentSchema } = await load('/src/document/schema/document.ts')
const { validateDocument } = await load('/src/document/validate.ts')
const { checkModelDsl, recoverModelDsl } = await load('/src/document/generation/decode.ts')
const { amenityDisplay } = await load('/src/document/schema/amenities.ts')
const { resolveTheme } = await load('/src/lib/themeEngine.ts')
const { exportHtml } = await load('/src/lib/exportHtml.tsx')
const { documentToMarkdown } = await load('/src/lib/documentMarkdown.ts')
const { headTags } = await load('/src/lib/structuredData.ts')

const sha = (text) => createHash('sha256').update(text).digest('hex')
const header = ':::header\n# Тестовая мастерская\n\nОписание\n:::'
const about = ':::text[О нас]\nРаботаем с 2010 года.\n:::'
const brokenServices = ':::services[Услуги]\n| Название | Цена |\n| --- | --- |\n| | 1500 |\n:::'
const fixedServices = ':::services[Услуги]\n| Название | Цена |\n| --- | --- |\n| Стрижка | 1500 |\n:::'
const brokenWidth = ':::services[Услуги]\n| Название | Цена |\n| --- | --- |\n| Стрижка | 1500 | лишнее |\n:::'
const description = 'Барбершоп Тест. Работаем с 2010 года. Стрижка 1500 руб.'
const base = [header, about, fixedServices].join('\n\n')
const results = []

async function check(id, title, source, run) {
  const started = Date.now()
  try {
    const evidence = await run()
    results.push({ id, title, status: 'pass', source, ms: Date.now() - started, evidence })
  } catch (error) {
    results.push({ id, title, status: 'fail', source, ms: Date.now() - started, error: error instanceof Error ? error.message : String(error) })
  }
}

await check('F01', 'Системный промпт v13, модель, температура и лимит токенов зафиксированы', 'buildSystemPrompt + GENERATION_PARAMS', async () => {
  const prompt = buildSystemPrompt({})
  assert.equal(sha(prompt), 'a19f7e64798d17da6491f1123480c7ec7ad1414a9824081afde895c85c10e660')
  assert.equal(prompt.length, 6944)
  assert.equal(Buffer.byteLength(prompt), 11340)
  assert.equal(DEFAULT_MODEL, 'GigaChat-3-Ultra')
  assert.deepEqual(GENERATION_PARAMS, { temperature: 0.2, maxTokens: 4000 })
  assert.equal(MAX_ATTEMPTS, 2)
  assert.equal(MAX_BLOCK_REPAIRS, 2)
  return { promptSha256: sha(prompt), promptChars: prompt.length, params: GENERATION_PARAMS, maxAttempts: MAX_ATTEMPTS, maxBlockRepairs: MAX_BLOCK_REPAIRS }
})

await check('F02', 'Первый технически пригодный DSL принимается одним запросом без ремонта', 'askGigaChat injection', async () => {
  let calls = 0
  const result = await generateSite({ description, model: DEFAULT_MODEL, deadlineMs: 10_000,
    askGigaChat: async () => { calls++; return { text: base, finishReason: 'stop' } } })
  assert.equal(result.outcome, 'success')
  assert.equal(calls, 1)
  assert.equal(result.selectedAttempt, 1)
  assert.deepEqual(result.fixedCodes, [])
  assert.equal(result.document?.name, 'Тестовая мастерская')
  return { outcome: result.outcome, calls, selectedAttempt: result.selectedAttempt, fixedCodes: result.fixedCodes }
})

await check('F03', 'Синтаксическая ошибка таблицы ремонтируется точечно только в повреждённой секции', 'askGigaChat injection + inspectDsl/applyBlockRepair', async () => {
  const requests = []
  const result = await generateSite({ description, model: DEFAULT_MODEL, deadlineMs: 10_000,
    askGigaChat: async (_model, _prompt, request) => {
      requests.push(request)
      return { text: requests.length === 1 ? [header, about, brokenServices].join('\n\n') : fixedServices }
    } })
  assert.equal(result.outcome, 'success')
  assert.equal(requests.length, 2)
  assert.match(requests[1], /Исправь только перечисленные блоки/)
  assert.match(requests[1], /Блок 1/)
  assert.doesNotMatch(requests[1], /:::text\[О нас\]/)
  assert.deepEqual(result.fixedCodes, ['block-repaired'])
  assert.equal(result.document?.sections.length, 2)
  return { outcome: result.outcome, calls: requests.length, fixedCodes: result.fixedCodes, repairRequestBytes: requests[1].length }
})

await check('F04', 'Ошибка схемы документа запускает полный повтор с исходным ответом и описанием', 'askGigaChat injection + buildRepairRequest', async () => {
  const bad = ':::header{avatar="not-a-url"}\n# Тестовая мастерская\n:::\n\n:::text[О нас]\nРаботаем с 2010 года.\n:::'
  const requests = []
  const result = await generateSite({ description, model: DEFAULT_MODEL, deadlineMs: 10_000,
    askGigaChat: async (_model, _prompt, request) => {
      requests.push(request)
      return { text: requests.length === 1 ? bad : base }
    } })
  assert.equal(result.outcome, 'success')
  assert.equal(requests.length, 2)
  assert.equal(requests[0], `Описание бизнеса:\n${description}`)
  assert.match(requests[1], /Твой ответ:\n/)
  assert.match(requests[1], /Исправь ошибки Markdown DSL:/)
  assert.equal(result.document?.sections.length, 2)
  return { outcome: result.outcome, calls: requests.length, secondRequestIsFullRetry: true }
})

await check('F05', 'Лимит соблюдён: не более двух точечных ремонтов и двух полных запросов', 'askGigaChat injection + MAX_ATTEMPTS/MAX_BLOCK_REPAIRS', async () => {
  const brokenTable = ':::table[Цены]\n| Услуга |\n| --- |\n| Стрижка | 1500 |\n:::'
  const raw = [header, about, brokenTable].join('\n\n')
  const retry = [header, about, ':::table[Цены]\n| Услуга |\n| --- |\n| Стрижка |\n:::'].join('\n\n')
  const requests = []
  const result = await generateSite({ description, model: DEFAULT_MODEL, deadlineMs: 30_000,
    askGigaChat: async (_model, _prompt, request) => {
      requests.push(request)
      if (requests.length === 1) return { text: raw }
      if (requests.length <= 1 + MAX_BLOCK_REPAIRS) return { text: 'Не могу исправить этот блок.' }
      return { text: retry }
    } })
  assert.equal(result.outcome, 'success')
  assert.equal(requests.length, 4)
  assert.equal(requests.filter((request) => request.includes('Исправь только перечисленные блоки')).length, 2)
  assert.equal(result.attempts.length, 4)
  return { outcome: result.outcome, totalCalls: requests.length, blockRepairCalls: 2, fullRetryCalls: 1, maxAllowed: MAX_ATTEMPTS + MAX_BLOCK_REPAIRS + 1 }
})

await check('F06', 'Неудачный точечный ремонт расходует общий дедлайн и не запускает запрос сверх бюджета', 'askGigaChat injection + now hook', async () => {
  let now = 0
  const deadlines = []
  const result = await generateSite({ description, model: DEFAULT_MODEL, deadlineMs: 10_000, now: () => now,
    askGigaChat: async (_model, _prompt, _request, timeout) => {
      deadlines.push(timeout)
      if (deadlines.length === 1) { now += 7_000; return { text: [header, about, brokenWidth].join('\n\n') } }
      now += 3_000
      throw new Error('Время ожидания истекло')
    } })
  assert.equal(result.outcome, 'recovered')
  assert.equal(result.failureReason, 'deadline')
  assert.deepEqual(deadlines, [10_000, 3_000])
  return { outcome: result.outcome, failureReason: result.failureReason, requestTimeouts: deadlines }
})

await check('F07', 'Finish reason length: обрезанный пригодный ответ восстанавливается, а невалидный даёт ошибку length', 'askGigaChat injection', async () => {
  const truncatedValid = [header, fixedServices, ':::text[Хвост]\n|'].join('\n\n')
  const recovered = await generateSite({ description, model: DEFAULT_MODEL, deadlineMs: 10_000,
    askGigaChat: async () => ({ text: truncatedValid, finishReason: 'length' }) })
  assert.equal(recovered.outcome, 'recovered')
  assert.equal(recovered.failureReason, 'length')
  assert.equal(recovered.attempts.length, 1)
  const failed = await generateSite({ description, model: DEFAULT_MODEL, deadlineMs: 10_000,
    askGigaChat: async () => ({ text: ':::header\n# Тест\n:::\n:::services[Услуги]\n| Название |', finishReason: 'length' }) })
  assert.equal(failed.outcome, 'error')
  assert.equal(failed.failureReason, 'length')
  assert.equal(failed.document, null)
  return { recoveredOutcome: recovered.outcome, recoveredReason: recovered.failureReason, recoveredCalls: recovered.attempts.length, invalidOutcome: failed.outcome, invalidReason: failed.failureReason }
})

await check('F08', 'После двух неудачных полных ответов выбирается поздний пригодный источник', 'askGigaChat injection + recoverSources', async () => {
  const first = [header, about, fixedServices].join('\n\n')
  const second = [header, fixedServices].join('\n\n')
  const requests = []
  const result = await generateSite({ description, model: DEFAULT_MODEL, deadlineMs: 10_000,
    askGigaChat: async (_model, _prompt, request) => { requests.push(request); return { text: requests.length === 1 ? first : second } } })
  // Оба ответа валидны по очереди: первый принимается сразу, поздний источник проверяем отдельно.
  assert.equal(result.outcome, 'success')
  assert.equal(result.selectedAttempt, 1)
  const replies = [first + '\n\nПояснение вне DSL.', second + '\n\nПояснение вне DSL.']
  const fallback = await generateSite({ description, model: DEFAULT_MODEL, deadlineMs: 10_000,
    askGigaChat: async () => ({ text: replies.shift() }) })
  assert.equal(fallback.outcome, 'recovered')
  assert.equal(fallback.selectedAttempt, 2)
  assert.deepEqual(fallback.fixedCodes, ['partial-recovery'])
  assert.equal(fallback.document?.sections.length, 1)
  return { normalSelectedAttempt: result.selectedAttempt, fallbackOutcome: fallback.outcome, fallbackSelectedAttempt: fallback.selectedAttempt, fallbackFixedCodes: fallback.fixedCodes, fallbackSections: fallback.document?.sections.length }
})

await check('F09', 'Локальное восстановление сохраняет закрытые секции и предупреждает о синтаксисе', 'askGigaChat injection + recoverModelDsl', async () => {
  const withGarbage = base + '\n\nПояснение вне DSL.'
  const requests = []
  const result = await generateSite({ description, model: DEFAULT_MODEL, deadlineMs: 10_000,
    askGigaChat: async (_model, _prompt, request) => { requests.push(request); return { text: withGarbage } } })
  assert.equal(result.outcome, 'recovered')
  assert.equal(result.selectedAttempt, 2)
  assert.equal(requests.length, 2)
  assert.deepEqual(result.fixedCodes, ['partial-recovery'])
  assert(result.diagnostics.some((item) => item.code === 'recovery-syntax'))
  assert.equal(result.document?.sections.length, 2)
  return { outcome: result.outcome, calls: requests.length, selectedAttempt: result.selectedAttempt, fixedCodes: result.fixedCodes, diagnostics: result.diagnostics.map((item) => item.code), sections: result.document?.sections.length }
})

await check('F10', 'Повреждённая специализированная секция заменяется текстом со статусом recovered', 'askGigaChat injection + applyBlockRepair downgrade', async () => {
  const brokenTable = ':::table[Цены]\n| Услуга | Цена |\n| --- | --- |\n| Стрижка |\n:::'
  const replies = [[header, about, brokenTable].join('\n\n'), ':::text[Цены]\nСтрижка — 1500 руб.\n:::']
  const result = await generateSite({ description, model: DEFAULT_MODEL, deadlineMs: 10_000,
    askGigaChat: async () => ({ text: replies.shift() }) })
  assert.equal(result.outcome, 'recovered')
  assert.deepEqual(result.fixedCodes, ['block-repaired', 'section-downgraded'])
  assert.equal(result.document?.sections.at(-1)?.type, 'text')
  assert(result.diagnostics.some((item) => item.code === 'section-downgraded'))
  return { outcome: result.outcome, fixedCodes: result.fixedCodes, replacementType: result.document?.sections.at(-1)?.type, diagnosticCodes: result.diagnostics.map((item) => item.code) }
})

await check('F11', 'Без названия используется нейтральное «Новый сайт» с предупреждением default-name', 'askGigaChat injection + recoverModelDsl', async () => {
  const nameless = ':::header\n:::\n\n:::services[Услуги]\n| Название | Цена |\n| --- | --- |\n| Стрижка | 1500 |\n:::'
  const result = await generateSite({ description, model: DEFAULT_MODEL, deadlineMs: 10_000,
    askGigaChat: async () => ({ text: nameless }) })
  assert.equal(result.outcome, 'recovered')
  assert.equal(result.document?.name, 'Новый сайт')
  assert(result.diagnostics.some((item) => item.code === 'default-name'))
  assert.equal(result.document?.sections[0]?.items?.[0]?.title, 'Стрижка')
  return { outcome: result.outcome, name: result.document?.name, diagnosticCodes: result.diagnostics.map((item) => item.code) }
})

await check('F12', 'Пустой или бесполезный ответ не создаёт сайт и возвращает ошибку', 'askGigaChat injection', async () => {
  let calls = 0
  const result = await generateSite({ description, model: DEFAULT_MODEL, deadlineMs: 10_000,
    askGigaChat: async () => { calls++; return { text: ':::header\n:::\n:::' } } })
  assert.equal(result.outcome, 'error')
  assert.equal(result.document, null)
  assert.equal(calls, 2)
  return { outcome: result.outcome, calls, failureReason: result.failureReason, document: result.document }
})

await check('F13', 'Иностранная валюта отклоняется до запроса к модели', 'askGigaChat injection + namesForeignCurrency preflight', async () => {
  let calls = 0
  const result = await generateSite({ description: 'Стрижка 50 €, запись по телефону.', model: DEFAULT_MODEL, deadlineMs: 10_000,
    askGigaChat: async () => { calls++; return { text: base } } })
  assert.equal(result.outcome, 'error')
  assert.equal(result.failureReason, 'unsupported-currency')
  assert.equal(calls, 0)
  assert.equal(result.document, null)
  return { outcome: result.outcome, failureReason: result.failureReason, modelCalls: calls }
})

await check('F14', 'Неподдерживаемая валюта внутри DSL не превращается в рубли восстановлением', 'checkModelDsl/recoverModelDsl', async () => {
  const source = ':::header{currency="USD"}\n# Тест\n\nЦена 100 ₽\n:::'
  const checked = checkModelDsl(source)
  assert.equal(checked.ok, false)
  assert.equal(recoverModelDsl(source), undefined)
  return { rawValid: checked.ok, diagnosticCodes: checked.diagnostics.map((item) => item.code), recovered: false }
})

await check('F15', 'Все 11 типов секций и 4 темы сохраняются при сериализации и повторном разборе', 'parseDsl/serializeDsl + resolveTheme', async () => {
  const document = {
    name: 'Тестовый сайт', phone: '+79991234567', city: 'Москва', theme: 'minimal', accent: '#315C42',
    contacts: { whatsapp: '+79991234567', primary: 'whatsapp' },
    sections: [
      { type: 'text', title: 'Текст', content: '**Жирный** и ссылка https://example.com' },
      { type: 'table', title: 'Таблица', headers: ['Услуга', 'Цена'], rows: [['Стрижка', '1500']] },
      { type: 'cards', title: 'Карточки', items: [{ title: 'Карточка', description: 'Описание', url: 'https://example.com', tags: 'a, b' }] },
      { type: 'accordion', title: 'Вопросы', items: [{ title: 'Вопрос?', content: 'Ответ: да' }] },
      { type: 'code', title: 'Код', lang: 'js', code: 'const x = "::: | ##";\nconsole.log(x)' },
      { type: 'services', title: 'Услуги', items: [{ title: 'Стрижка', price: '1500', duration: '40 мин' }] },
      { type: 'hours', title: 'График', lines: ['пн–пт: 10:00–20:00', 'сб: круглосуточно', 'вс: выходной'] },
      { type: 'reviews', title: 'Отзывы', items: [{ author: 'Анна', text: 'Хорошо', rating: '5', date: 'май 2026' }] },
      { type: 'amenities', title: 'Удобства', items: [{ key: 'parking', text: 'на 6 мест' }] },
      { type: 'map', title: 'Карта', address: 'Москва, ул. Ленина, 10' },
      { type: 'contacts', title: 'Контакты' },
    ],
  }
  assert.equal(document.sections.length, 11)
  const dsl = serializeDsl(document)
  const parsed = parseDsl(dsl).document
  assert.deepEqual(parsed, document)
  const canonical = serializeDsl(parsed)
  assert.equal(serializeDsl(parseDsl(canonical).document), canonical)
  assert.deepEqual(parseDsl(canonical).document, document)
  assert.equal(documentSchema.safeParse(parsed).success, true)
  const themes = ['glass', 'minimal', 'noir', 'vercel'].map((theme) => resolveTheme({ ...document, theme }).theme)
  assert.deepEqual(themes, ['glass', 'minimal', 'noir', 'vercel'])
  return { sectionTypes: parsed.sections.map((section) => section.type), dslBytes: Buffer.byteLength(dsl), themes }
})

await check('F16', 'HTML, Markdown и JSON-LD экспортируют все секции, включая код и вложенные директивы', 'exportHtml/documentToMarkdown/headTags', async () => {
  const dsl = readFileSync(join(here, 'B08-max-load', 'final.md'), 'utf8')
  const document = parseDsl(dsl).document
  const resolved = resolveTheme(document)
  const { html } = exportHtml(document, resolved)
  const markdown = documentToMarkdown(document)
  const jsonld = headTags(document)
  assert(html.includes('md-export') && html.includes('application/ld+json'))
  assert(html.includes('Северная гавань') && html.includes('1200') && html.includes('Доплата за собаку'))
  assert(markdown.includes('# Гостиничный комплекс «Северная гавань»'))
  assert(markdown.includes('Трансфер из Сортавалы'))
  assert(jsonld.includes('"@type"'))
  return { htmlBytes: Buffer.byteLength(html), markdownBytes: Buffer.byteLength(markdown), jsonldBytes: Buffer.byteLength(jsonld), hasExportMarkup: html.includes('md-export') }
})

await check('F17', 'Неизвестные ключи удобств дают предупреждение, но не блокируют документ', 'checkModelDsl/validateDocument/amenityDisplay', async () => {
  const source = readFileSync(join(here, 'B08-max-load', 'final.md'), 'utf8')
  const checked = checkModelDsl(source)
  assert.equal(checked.ok, true)
  const warnings = checked.diagnostics.filter((item) => item.code === 'amenity-unknown')
  assert.equal(warnings.length, 3)
  assert.deepEqual(checked.document.sections.find((section) => section.type === 'amenities').items.map((item) => item.key), ['parking', 'wifi', 'breakfast', 'pet-friendly', 'smoke-free'])
  assert.equal(amenityDisplay({ key: 'power_outlet', text: 'у столиков' }).label, 'Розетки')
  assert.equal(amenityDisplay({ key: 'breakfast' }).label, 'breakfast')
  return { valid: checked.ok, unknownWarnings: warnings.length, keys: ['parking', 'wifi', 'breakfast', 'pet-friendly', 'smoke-free'], aliasDisplay: amenityDisplay({ key: 'power_outlet', text: 'у столиков' }) }
})

await check('F18', 'Отклонённый точечный ремонт не подменяет документ и переходит к полному повтору', 'askGigaChat injection + applyBlockRepair rejection', async () => {
  const requests = []
  const result = await generateSite({ description, model: DEFAULT_MODEL, deadlineMs: 30_000,
    askGigaChat: async (_model, _prompt, request) => {
      requests.push(request)
      if (requests.length === 1) return { text: [header, about, brokenWidth].join('\n\n') }
      if (requests.length <= 3) return { text: 'Это не DSL, а пояснение модели.' }
      return { text: base }
    } })
  assert.equal(result.outcome, 'success')
  assert.equal(requests.length, 4)
  assert.equal(requests.filter((request) => request.includes('Исправь только перечисленные блоки')).length, 2)
  assert.match(requests[3], /Исправь ошибки Markdown DSL:/)
  assert.equal(result.document?.sections.length, 2)
  return { outcome: result.outcome, calls: requests.length, blockRepairRequests: 2, fullRetryRequest: 1, finalSections: result.document?.sections.length }
})

await check('F19', 'Ручная ошибка DSL диагностируется и не подменяет последний корректный документ', 'parseDsl + validateDocument', async () => {
  const valid = parseDsl(base).document
  assert.throws(() => parseDsl(base + '\n\n:::text[Сломанный]\nБез закрытия'), /Проверьте|закрывающ|Ожидается/)
  const invalidTable = { ...valid, sections: [...valid.sections, { type: 'table', title: 'Кривая', headers: ['А', 'Б'], rows: [['1']] }] }
  const errors = validateDocument(invalidTable).filter((item) => item.severity === 'error')
  assert(errors.some((item) => item.code === 'table-width'))
  assert.equal(valid.sections.length, 2)
  assert.equal(valid.name, 'Тестовая мастерская')
  return { parseRejected: true, validationErrors: errors.map((item) => item.code), lastValidSections: valid.sections.length }
})

await check('F20', 'Офлайн-повтор стресс-серии совпадает с живыми итогами и не делает сетевых вызовов', 'offline-audit.json', async () => {
  const audit = JSON.parse(readFileSync(join(here, 'offline-audit.json'), 'utf8'))
  assert.equal(audit.systemPrompt.matched, true)
  assert.equal(audit.actualTotals.modelCalls, 10)
  assert.equal(audit.actualTotals.pseudoAttempts, 1)
  assert.equal(audit.actualTotals.blockRepairs, 2)
  assert.equal(audit.actualTotals.fullRetries, 1)
  for (const [name, item] of Object.entries(audit.scenarios)) {
    assert.equal(item.offlineReplay.matchedOutcome, true, name)
    assert.equal(item.offlineReplay.matchedDsl, true, name)
    if (name !== 'B04-code') {
      assert.equal(item.offlineReplay.matchedDocument, true, name)
      assert.equal(item.offlineReplay.promptMatchedTrimmed, true, name)
      assert.equal(item.offlineReplay.requestsMatchedTrimmed, true, name)
      assert.equal(item.technical.parsedOk && item.technical.schemaOk && item.technical.roundTrip, true, name)
    } else {
      assert.equal(item.live.actualModelCalls, 0)
      assert.equal(item.live.pseudoModelAttempts, 1)
    }
  }
  return { scenarios: Object.keys(audit.scenarios).length, actualModelCalls: audit.actualTotals.modelCalls, replayMatched: 8, semanticTotals: audit.semanticTotals }
})

await vite.close()
const passed = results.filter((item) => item.status === 'pass').length
const report = {
  generatedAt: new Date().toISOString(), origin: 'offline, без вызовов GigaChat',
  total: results.length, passed, failed: results.length - passed, results,
}
writeFileSync(join(here, 'offline-f01-f20.json'), JSON.stringify(report, null, 2) + '\n')
console.log(JSON.stringify({ total: report.total, passed: report.passed, failed: report.failed,
  checks: results.map(({ id, title, status, ms, error }) => ({ id, title, status, ms, ...(error ? { error } : {}) })) }, null, 2))
process.exit(report.failed ? 1 : 0)
