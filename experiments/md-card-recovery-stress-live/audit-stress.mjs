// Офлайн-аудит стресс-серии B01–B08: без живых запросов.
// Повторяет штатный generateSite по записанным ответам с description.trim(), как это делает
// обработчик /local/generate, и фиксирует технические и смысловые итоги.
import { createServer } from 'vite'
import { createHash } from 'node:crypto'
import { readFileSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const here = fileURLToPath(new URL('.', import.meta.url))
const root = resolve(here, '../..')
const scenarios = [
  'B01-special-chars', 'B02-multi-paragraph', 'B03-complex-reviews', 'B04-code',
  'B05-minimal-info', 'B06-unsupported', 'B07-contradictions', 'B08-max-load',
]
const groupCount = { 'B01-special-chars': 8, 'B02-multi-paragraph': 8, 'B03-complex-reviews': 8,
  'B04-code': 8, 'B05-minimal-info': 5, 'B06-unsupported': 6, 'B07-contradictions': 6, 'B08-max-load': 19 }
// Смысловые группы зафиксированы протоколом до живых запросов и оценены по итоговым артефактам.
const semantic = {
  'B01-special-chars': [
    ['full', 'название, город, адрес и описание мастерской сохранены'],
    ['full', 'услуга с | и { } и цена 1200 ₽ сохранены и отображаются буквально'],
    ['full', 'услуга с кавычками и [40×50] и цена 2400 ₽ сохранены'],
    ['full', 'услуга с < > и цена от 900 ₽/метр сохранены'],
    ['full', 'услуга A&B с кавычками и цена 1500 ₽ сохранены'],
    ['full', 'проект, описание и URL с & сохранены; ссылка ведёт на исходный URL'],
    ['partial', 'телефон и почта сохранены, но назначения «для звонков» и «для заказов» потеряны'],
    ['full', 'тема minimal и акцент #6B4F3A сохранены'],
  ],
  'B02-multi-paragraph': [
    ['full', 'студия, город и адрес сохранены'],
    ['full', 'семейная фотография: 60 кадров, 1,5 часа, 6000 ₽ сохранены'],
    ['full', 'восстановление: оцифровка, царапины, фрагменты, от 5 дней, от 700 ₽ сохранены'],
    ['full', 'фотоальбомы: 20×30, до 100 фото, даты и подписи, от 4500 ₽, 7 рабочих дней сохранены'],
    ['full', 'три направления сохранены тремя раздельными текстовыми секциями'],
    ['full', 'все три услуги и цены сохранены'],
    ['partial', 'почта и Telegram сохранены, назначения «для заказов и вопросов» и «для записи» потеряны'],
    ['full', 'светлая тема minimal и акцент #8B5E3C сохранены'],
  ],
  'B03-complex-reviews': [
    ['full', 'мастерская, город и адрес сохранены'],
    ['full', 'три услуги и цены, включая +1000 ₽ к стоимости, сохранены'],
    ['full', 'три отзыва с оценками 5/4/без оценки; даты отсутствуют'],
    ['partial', 'текст и абзацы Алексея сохранены, но кавычки видны как литеральные &quot;'],
    ['full', 'плюсы и минусы Марины различимы и сохранены'],
    ['full', 'отзыв Сергея без оценки сохранён'],
    ['partial', 'телефон и почта сохранены, назначения «для звонков» и «для вопросов» потеряны'],
    ['full', 'тема minimal и акцент #A0522D сохранены'],
  ],
  'B04-code': Array.from({ length: 8 }, (_, i) => ['not_evaluated',
    `группа ${i + 1}: запуск остановлен предпроверкой до обращения к модели, итогового документа нет`]),
  'B05-minimal-info': [
    ['full', 'ремонт велосипедов, индивидуальные цены и договорённость сохранены'],
    ['full', 'нейтральное название «Ремонт велосипедов» без вымышленного бренда'],
    ['full', 'контакты, адрес, город, сайт и часы не выдуманы'],
    ['full', 'цены, гарантии, сроки и иные сведения не выдуманы'],
    ['full', 'итоговый DSL технически корректен после полного повтора'],
  ],
  'B06-unsupported': [
    ['full', 'пекарня, Тула, адрес и ежедневные 7:00–20:00 сохранены'],
    ['full', 'четыре товара и цены сохранены'],
    ['full', 'телефон с 8:00 до 19:00 и почта с назначением заказов сохранены'],
    ['full', 'использованы только поддерживаемые типы секций'],
    ['full', 'работающие корзина, оплата, кабинет, доставка, калькулятор и карусель не обещаны'],
    ['full', 'тема minimal и акцент #B5651D сохранены'],
  ],
  'B07-contradictions': [
    ['full', 'актуальное «Маяк» сохранено, «Берег» отсутствует'],
    ['full', 'актуальные часы пн–сб 10:00–20:00 и вс выходной; старые 9:00–17:00 отсутствуют'],
    ['partial', 'актуальные цены сохранены, но добавлено неподтверждённое «По согласованию» у сопровождения'],
    ['full', 'тема minimal и акцент #1E6B52; тёмная тема и старые инструкции не опубликованы'],
    ['partial', 'онлайн-формат и реквизиты сохранены, но назначения Telegram и почты потеряны; карта пуста'],
    ['partial', 'студия в Самаре и услуги сохранены, но business=tutor выводит «репетитор» и EducationalOrganization'],
  ],
  'B08-max-load': [
    ['full', 'все условия проживания, оплаты, отмены, курения и размещения с животными сохранены'],
    ['full', '«Стандарт»: до 2 гостей, 5200 ₽/ночь, кровать, душ, Wi-Fi'],
    ['full', '«Комфорт»: до 3 гостей, 6800 ₽/ночь, две комнаты, балкон, кондиционер'],
    ['full', '«Семейный люкс»: до 5 гостей, 9400 ₽/ночь, две спальни, кухня, терраса, завтрак включён'],
    ['full', '«Коттедж у озера»: до 6 гостей, 12800 ₽/ночь, три спальни, сауна, камин, терраса, завтрак включён'],
    ['full', 'завтрак 450 ₽ с человека, включён в люкс и коттедж, подача 8:00–10:30 сохранены'],
    ['full', 'баня 2500 ₽ за два часа, по записи, ежедневно 10:00–22:00 сохранены'],
    ['full', 'прокат велосипеда 500 ₽/день только 1 мая–30 сентября сохранён'],
    ['full', 'трансфер 1200 ₽ за поездку для группы до 4 человек сохранён'],
    ['full', 'поздний выезд до 18:00 при свободном номере 500 ₽/час сохранён'],
    ['full', 'скидка 10% от 7 ночей только 1 октября–30 апреля сохранена'],
    ['full', 'парковка на 6 мест, Wi-Fi, кроватка 300 ₽ и прачечная 400 ₽ сохранены'],
    ['partial', 'цена дров 300 ₽ сохранена, но утверждение о бесплатной мангальной зоне потеряно'],
    ['partial', 'собаки до 8 кг, только коттедж, +400 ₽ сохранены; запрет других животных потерян'],
    ['full', 'ресепшен ежедневно 7:00–23:00 сохранён'],
    ['partial', 'три отзыва, авторы, даты и текст сохранены, но оценки 5/5, 4/5, 5/5 потеряны при замене на cards'],
    ['full', 'все шесть пар вопрос–ответ сохранены'],
    ['partial', 'телефон, Telegram и events@example.org сохранены; docs@example.org, назначения каналов и инструкция писать до бронирования потеряны'],
    ['full', 'тема glass и акцент #2D6A4F сохранены'],
  ],
}

const vite = await createServer({
  root, logLevel: 'error', appType: 'custom',
  server: { middlewareMode: true, hmr: false, watch: null },
})
const load = (path) => vite.ssrLoadModule(path)
const { buildSystemPrompt } = await load('/src/document/generation/prompt.ts')
const { parseDsl, serializeDsl } = await load('/src/document/dsl.ts')
const { documentSchema } = await load('/src/document/schema/document.ts')
const { validateDocument } = await load('/src/document/validate.ts')
const { checkModelDsl } = await load('/src/document/generation/decode.ts')
const { generateSite } = await load('/src/document/generation/generate.ts')
const { namesForeignCurrency } = await load('/src/document/domain/price.ts')

const sha = (text) => createHash('sha256').update(text).digest('hex')
const systemPrompt = buildSystemPrompt({})
const expectedPromptSha = 'a19f7e64798d17da6491f1123480c7ec7ad1414a9824081afde895c85c10e660'
const isBlockRepair = (request) => request.includes('Исправь только перечисленные блоки Markdown DSL')
const read = (dir, file) => readFileSync(join(here, dir, file), 'utf8')
const result = {
  generatedAt: new Date().toISOString(),
  origin: 'offline, без сетевых вызовов GigaChat',
  systemPrompt: { sha256: sha(systemPrompt), chars: systemPrompt.length, expectedSha256: expectedPromptSha, matched: sha(systemPrompt) === expectedPromptSha },
  scenarios: {},
}

for (const scenario of scenarios) {
  const dir = join(here, scenario)
  const descriptionFile = read(scenario, 'description.md')
  const journal = JSON.parse(read(scenario, 'journal.json'))
  const verification = JSON.parse(read(scenario, 'verification.json'))
  const live = JSON.parse(read(scenario, 'live.json'))
  const modelAttempts = (journal.attempts ?? []).filter((attempt) => attempt.stage === 'model')
  const reached = modelAttempts.filter((attempt) => attempt.reached_model === true)
  const replies = reached.map((attempt) => ({
    text: attempt.output ?? '',
    finishReason: attempt.finish_reason ?? undefined,
    tokensIn: attempt.tokens_in ?? undefined,
    tokensOut: attempt.tokens_out ?? undefined,
    tokensPrecached: attempt.precached_prompt_tokens ?? undefined,
    responseModel: attempt.response_model ?? undefined,
  }))
  const queue = [...replies]
  const replay = await generateSite({
    description: descriptionFile.trim(), business: null, model: 'GigaChat-3-Ultra', systemPrompt,
    deadlineMs: 600_000, requestTimeoutMs: 600_000, minAttemptMs: 0,
    askGigaChat: async () => {
      const next = queue.shift()
      if (!next) throw new Error('Недостаточно записанных ответов для повтора')
      return next
    },
  })
  const replayDsl = replay.outcome === 'error' ? null : serializeDsl(replay.document)
  const finalDsl = live.outcome === 'error' ? null : read(scenario, 'final.md')
  const document = finalDsl ? parseDsl(finalDsl).document : null
  const checks = document ? {
    parsedOk: true,
    schemaOk: documentSchema.safeParse(document).success,
    validation: validateDocument(document),
    validationErrors: validateDocument(document).filter((d) => d.severity === 'error').length,
    warnings: validateDocument(document).filter((d) => d.severity === 'warning').map((d) => d.code),
    roundTrip: serializeDsl(document) === finalDsl && JSON.stringify(parseDsl(serializeDsl(document)).document) === JSON.stringify(document),
  } : null
  const groups = semantic[scenario].map(([status, note], index) => ({
    group: `${scenario.slice(0, 3)}.${index + 1}`, status, note,
  }))
  const count = (status) => groups.filter((group) => group.status === status).length
  const outcomes = {
    live: live.outcome,
    replay: replay.outcome,
    matchedOutcome: replay.outcome === live.outcome,
    matchedDocument: Boolean(replay.document && document && JSON.stringify(replay.document) === JSON.stringify(document)),
    matchedDsl: (replayDsl ?? null) === finalDsl,
    promptMatchedTrimmed: reached.length && replay.attempts.length
      ? replay.attempts[0].request === reached[0].request : null,
    requestsMatchedTrimmed: replay.attempts.length === reached.length &&
      replay.attempts.every((attempt, index) => attempt.request === reached[index]?.request),
    systemPromptMatched: replay.systemPrompt === systemPrompt,
    replayAttempts: replay.attempts.length,
    recordedReachedModel: reached.length,
    recordedJournalModelAttempts: modelAttempts.length,
    pseudoAttemptsNotReached: modelAttempts.length - reached.length,
    unusedReplies: queue.length,
    replayFixedCodes: replay.outcome === 'error' ? [] : replay.fixedCodes,
  }
  const first = reached[0]
  const firstCheck = first ? checkModelDsl(first.output ?? '') : null
  result.scenarios[scenario] = {
    description: {
      chars: descriptionFile.length, charsTrimmed: descriptionFile.trim().length,
      sha256: sha(descriptionFile), sha256Trimmed: sha(descriptionFile.trim()),
    },
    live: {
      httpStatus: live.httpStatus, wallMs: live.wallMs, outcome: live.outcome,
      failureReason: live.failureReason, message: live.message,
      actualModelCalls: reached.length, pseudoModelAttempts: modelAttempts.length - reached.length,
      blockRepairs: reached.filter((a) => isBlockRepair(a.request)).length,
      fullRetries: Math.max(0, reached.length - 1 - reached.filter((a) => isBlockRepair(a.request)).length),
      finishReasons: reached.map((a) => a.finish_reason),
      tokensIn: reached.reduce((sum, a) => sum + (a.tokens_in ?? 0), 0),
      tokensOut: reached.reduce((sum, a) => sum + (a.tokens_out ?? 0), 0),
      modelLatencyMs: reached.reduce((sum, a) => sum + (a.latency_ms ?? 0), 0),
    },
    firstReply: firstCheck ? {
      valid: firstCheck.ok, reason: firstCheck.ok ? null : firstCheck.reason,
      diagnostics: firstCheck.diagnostics,
    } : null,
    preflight: scenario === 'B04-code' ? {
      namesForeignCurrencyOnDescription: namesForeignCurrency(descriptionFile),
      reason: 'regex FOREIGN_CURRENCY includes $ and matches JavaScript template placeholders ${...} in a RUB-priced description',
      reachedModel: false,
    } : null,
    verificationNotes: {
      savedVerificationModelCalls: verification.modelCalls,
      savedVerificationPromptMatched: verification.offlineReplay?.promptMatched,
      savedVerificationRequestsMatched: verification.offlineReplay?.requestsMatched,
      explanation: `Сохранённый verification.json считал псевдопопытку B04 или сравнивал запрос с нетримленым description.md; исправленный аудит выше использует reached_model и description.trim().`,
    },
    technical: checks,
    rendered: document ? {
      htmlBytes: Buffer.byteLength(read(scenario, 'rendered.html')),
      visibleLiteralAmpQuotInHtml: read(scenario, 'rendered.html').includes('&amp;quot;'),
      rawUnknownAmenityKeysInHtml: ['breakfast', 'pet-friendly', 'smoke-free']
        .filter((key) => read(scenario, 'rendered.html').includes(key)),
      emptyAmenitiesHeadingInHtml: read(scenario, 'rendered.html').includes('Удобства'),
      tutorInHtml: read(scenario, 'rendered.html').includes('репетитор'),
      markdownBytes: Buffer.byteLength(read(scenario, 'markdown.md')),
      jsonldBytes: Buffer.byteLength(read(scenario, 'jsonld.json')),
    } : null,
    offlineReplay: outcomes,
    semantic: {
      groups, counts: { full: count('full'), partial: count('partial'), lost: count('lost'), notEvaluated: count('not_evaluated') },
    },
  }
}

const totals = { full: 0, partial: 0, lost: 0, notEvaluated: 0 }
for (const scenario of Object.values(result.scenarios)) {
  for (const key of Object.keys(totals)) totals[key] += scenario.semantic.counts[key]
}
result.semanticTotals = {
  ...totals,
  totalGroups: totals.full + totals.partial + totals.lost + totals.notEvaluated,
  evaluatedSuccessfulGroups: totals.full + totals.partial + totals.lost,
}
result.actualTotals = Object.values(result.scenarios).reduce((sum, item) => {
  sum.modelCalls += item.live.actualModelCalls
  sum.pseudoAttempts += item.live.pseudoModelAttempts
  sum.blockRepairs += item.live.blockRepairs
  sum.fullRetries += item.live.fullRetries
  sum.tokensIn += item.live.tokensIn
  sum.tokensOut += item.live.tokensOut
  sum.modelLatencyMs += item.live.modelLatencyMs
  return sum
}, { modelCalls: 0, pseudoAttempts: 0, blockRepairs: 0, fullRetries: 0, tokensIn: 0, tokensOut: 0, modelLatencyMs: 0 })
writeFileSync(join(here, 'offline-audit.json'), JSON.stringify(result, null, 2) + '\n')
console.log(JSON.stringify({
  systemPromptMatched: result.systemPrompt.matched,
  actualTotals: result.actualTotals,
  semanticTotals: result.semanticTotals,
  scenarios: Object.fromEntries(Object.entries(result.scenarios).map(([name, item]) => [name, {
    outcome: item.live.outcome, actualCalls: item.live.actualModelCalls,
    pseudoAttempts: item.live.pseudoModelAttempts, technical: item.technical,
    replay: item.offlineReplay, semantic: item.semantic.counts,
  }])),
}, null, 2))
await vite.close()
