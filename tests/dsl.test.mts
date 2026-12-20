import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, mkdirSync, readFileSync, rmSync, symlinkSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { test } from 'node:test'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { createServer } from 'vite'
import { z } from 'zod'
import { toCardData } from '../scripts/legacy/cardData.ts'
import { DEFAULT_MODEL, GENERATION_PARAMS, MAX_ATTEMPTS, generateSite } from '../src/document/generation/generate.ts'
import type { Diagnostic } from '../src/document/validate.ts'
import { buildGenerationRun, countDiagnostics } from '../src/document/generation/journal.ts'
import { buildSystemPrompt, getJsonSchema } from '../src/document/generation/prompt.ts'
import { parseMarkdown } from '../scripts/legacy/parser.ts'
import { convertStoredDsl } from '../scripts/legacy/siteDsl.ts'
import { serializeChecked } from '../scripts/legacy/serialize.ts'
import { validateDocument } from '../src/document/validate.ts'
import { documentSchema, type DocumentJson } from '../src/document/schema/document.ts'
import { parseDsl, serializeDsl } from '../src/document/dsl.ts'
import { amenityDisplay, canonicalAmenityKey, isKnownAmenity } from '../src/document/schema/amenities.ts'
import { BUSINESSES, BUSINESS_NAMES } from '../src/document/schema/header.ts'
import { documentToMarkdown } from '../src/lib/documentMarkdown.ts'

const root = fileURLToPath(new URL('../', import.meta.url))
const fixtureCommit = '267f8aa415051dd0f78911d43e99030cc15587dd'
const refactorBase = '3177b4dd999b5ee99c7a5356cbd243ab26ef2566'
const baselineCommits = ['cba3ec3', '846090f', '26fe5109a3dcd6488bcce428fc6c2a20fcad5ad6', refactorBase] as const

function checkoutFiles(target: string, commit: string, path: string) {
  mkdirSync(target)
  const archive = execFileSync('git', ['archive', commit, path], { cwd: root })
  execFileSync('tar', ['-xf', '-', '-C', target], { input: archive })
}

const load = (path: string) => import(pathToFileURL(path).href)

// Исторические версии знали только фиксированный список удобств.
// Свободное название — утверждённое расширение грамматики, остальную схему сравниваем строго.
function normalizeAmenitiesSchema(value: unknown): unknown {
  if (!value || typeof value !== 'object') return value
  if (Array.isArray(value)) return value.map(normalizeAmenitiesSchema)
  const copy = Object.fromEntries(Object.entries(value).map(([key, item]) => [key, normalizeAmenitiesSchema(item)]))
  const properties = copy.properties as Record<string, any> | undefined
  const amenityKey = properties?.items?.items?.properties?.key
  if (properties?.type?.const === 'amenities' && amenityKey) {
    properties.items.items.properties.key = { type: 'string' }
  }
  return copy
}

// В промпте изменилось только описание удобств.
const currentAmenitiesHint = 'amenities — подтверждённые удобства: известное запиши его ключом, а удобство без подходящего ключа — коротким русским названием из описания'
const previousAmenitiesHint = 'amenities — подтверждённые удобства с ключами из схемы'
const normalizePrompt = (text: string) => text.replace(currentAmenitiesHint, previousAmenitiesHint)

function rendered(card: ReturnType<typeof toCardData>) {
  // Специализированные темы используют поля блока. content у них раньше дублировал исходный DSL.
  return JSON.parse(JSON.stringify({
    ...card,
    sections: card.sections.map((section) => section.type === 'text' ? section : { ...section, content: '' }),
  }))
}

// Для прикладных проверок подставляем тот же набор полей в Markdown DSL.
async function processResponse(output: string, description: string) {
  const dsl = serializeDsl(JSON.parse(output))
  const result = await generateSite({
    description, model: DEFAULT_MODEL, askGigaChat: async () => ({ text: dsl }), deadlineMs: 120_000,
  })
  return result
}

function summarizeResponse(output: string, result: Awaited<ReturnType<typeof generateSite>>) {
  const attempt = result.attempts[0]
  const stage = (text: string, diagnostics: Diagnostic[]) => ({
    output: text, diagnostics, counts: countDiagnostics(diagnostics),
  })
  const model = stage(output, result.outcome === 'error' ? attempt.decodeDiagnostics ?? [] : [])
  if (result.outcome === 'error') {
    return { ok: false, outcome: result.failureReason ?? result.outcome, model, autofix: null }
  }
  const { document: value, diagnostics, fixedCodes } = result
  return { ok: true, outcome: result.outcome, model, autofix: { ...stage(serializeChecked(value), diagnostics), fixedCodes } }
}

// Пересчитывает missingData текущими кодами, чтобы сравнивать исторические версии по диагностике.
const currentCounts = <T extends { diagnostics: Diagnostic[] } | null>(stage: T): T =>
  stage && { ...stage, counts: countDiagnostics(stage.diagnostics) }

function responseSummary(result: ReturnType<typeof summarizeResponse>) {
  return {
    ok: result.ok,
    output: result.autofix?.output,
    raw: result.model.output,
    modelCodes: result.model.diagnostics.map(({ code }) => code).sort(),
    fixedCodes: result.autofix?.fixedCodes,
    // Исторические версии считали missingData по своим кодам; сравниваем оба ряда текущим счётчиком.
    counts: result.autofix ? countDiagnostics(result.autofix.diagnostics) : undefined,
    codes: result.autofix?.diagnostics.map(({ code }) => code).sort(),
  }
}

test('JSON Schema для промпта сохраняет структуру Zod и исключает примеры', () => {
  const expected = z.toJSONSchema(documentSchema, {
    override: ({ jsonSchema }) => { delete jsonSchema.examples },
  })
  assert.equal(JSON.stringify(getJsonSchema()), JSON.stringify(expected))
})

test('DSL-промпт сохраняет справочник полей и выбранную нишу', () => {
  const base = buildSystemPrompt()
  assert(base.includes('Синтаксис Markdown DSL'))
  for (const business of BUSINESS_NAMES) {
    const prompt = buildSystemPrompt({ business })
    assert(prompt.includes(`Ориентир из интерфейса: ${BUSINESSES[business]}.`))
    assert(prompt.endsWith(base.slice(base.indexOf('\n\n'))))
  }
})

test('регрессия схемы и архивных ответов относительно четырёх исходных версий', async () => {
  const temp = mkdtempSync(join(tmpdir(), 'md-card-regression-'))
  try {
    const fixtures = join(temp, 'archive')
    checkoutFiles(fixtures, fixtureCommit, 'tests/fixtures/generation')
    const { ALL_REAL_RUNS } = await load(join(fixtures, 'tests/fixtures/generation/allRuns.ts'))
    const { extractHistoricalMarkdown } = await load(join(fixtures, 'tests/fixtures/generation/historicalResponses.ts'))
    const malformed = new Map([
      ['run3/3-Lightning/3-nails/markdown', /закрытая шапка/],
      ['run3/3-Lightning/4-photographer/markdown', /закрытая шапка/],
      ['run3/3-Lightning/5-dirty/markdown', /закрытая шапка/],
      ['run3/3-Lightning/7-nails-floor/markdown', /повторяется/],
      ['run3/3-Lightning/8-photographer-messenger/markdown', /закрытая шапка/],
      ['run3/3-Lightning/12-no-punctuation/markdown', /закрытая шапка/],
      ['run3/3-Lightning/13-english/markdown', /закрытая шапка/],
    ])
    const migratedPrimary: Record<string, string> = {
      'run3/3-Lightning/2-tutor-online/markdown': 'whatsapp',
      'run3/3-Lightning/9-tutor-district/markdown': 'telegram',
    }
    const currentBase = join(temp, 'f6c5d4d')
    checkoutFiles(currentBase, 'f6c5d4d', 'src')
    symlinkSync(join(root, 'node_modules'), join(currentBase, 'node_modules'), 'dir')
    const originalGenerator = await load(join(currentBase, 'src/dsl/generation/generate.ts'))
    const originalPrompt = await load(join(currentBase, 'src/dsl/generation/prompt.ts'))
    // Архивные JSON-ответы воспроизводит исходный конвейер из Git.
    const archive = join(temp, '75f4b7a')
    checkoutFiles(archive, '75f4b7a', 'src')
    symlinkSync(join(root, 'node_modules'), join(archive, 'node_modules'), 'dir')
    const archived = await load(join(archive, 'src/document/generation/generate.ts'))
    const archivedPrompt = await load(join(archive, 'src/document/generation/prompt.ts'))
    const summarizeArchivedResponse = (output, old) => {
      const checked = old.attempts[0].document
      return summarizeResponse(output, checked
        ? { ...old, document: checked.value, diagnostics: checked.diagnostics, fixedCodes: checked.fixedCodes }
        : { ...old, outcome: 'error', failureReason: old.failureReason ?? old.outcome })
    }
    const processArchivedResponse = async (output: string, description: string) => summarizeArchivedResponse(output, await archived.generateSite({
      format: 'json', description, model: DEFAULT_MODEL, deadlineMs: 120_000, askGigaChat: async () => ({ text: output }),
    }))
    for (const business of [undefined, ...BUSINESS_NAMES]) {
      const promptText = (text: string) => normalizePrompt(text.slice(0, text.indexOf('\n\nJSON Schema:')))
      assert.equal(promptText(archivedPrompt.buildSystemPrompt({ business, format: 'json' })), promptText(originalPrompt.buildSystemPrompt({ business })))
    }
    for (const run of ALL_REAL_RUNS.filter((entry: { mode: string }) => entry.mode === 'json')) {
      const options = { description: run.description, model: DEFAULT_MODEL, askGigaChat: async () => ({ text: run.output }), deadlineMs: 120_000 }
      const expected = await originalGenerator.generateSite(options)
      const actual = await archived.generateSite({ ...options, format: 'json' })
      assert.equal(actual.outcome, expected.outcome, run.name)
      assert.equal(actual.attempts.length, expected.attempts.length, run.name)
      assert.equal(actual.document ? serializeChecked(actual.document) : null, expected.markdown, run.name)
    }
    for (const commit of baselineCommits) {
      const baseline = join(temp, commit)
      checkoutFiles(baseline, commit, 'src')
      symlinkSync(join(root, 'node_modules'), join(baseline, 'node_modules'), 'dir')
      const generationDir = commit === refactorBase ? 'src/dsl/generation' : 'src/dsl'
      const previous = await load(join(baseline, generationDir, 'generate.ts'))
      const previousPrompt = await load(join(baseline, generationDir, 'prompt.ts'))
      assert.deepEqual(GENERATION_PARAMS, previous.GENERATION_PARAMS)
      assert.equal(DEFAULT_MODEL, previous.DEFAULT_MODEL)
      assert.equal(MAX_ATTEMPTS, previous.MAX_ATTEMPTS)
      const schemaShape = (schema: unknown) => {
        const normalized = normalizeAmenitiesSchema(schema) as any
        for (const field of ['business', 'phone', 'address', 'city', 'currency', 'contacts']) delete normalized.properties[field]
        for (const section of normalized.properties.sections.items.oneOf) {
          const type = section.properties.type.const
          if (type === 'map') section.required = ['type', 'title']
          if (type === 'contacts') section.properties = { type: section.properties.type, title: section.properties.title }
        }
        return JSON.stringify(normalized, (key, value) => key === 'description' && typeof value === 'string' ? undefined : value)
      }
      assert.equal(schemaShape(getJsonSchema()), schemaShape(previousPrompt.getJsonSchema()), commit)
      const previousParser = await load(join(baseline, 'src/dsl/parser.ts'))
      const usesDocumentModel = commit === baselineCommits[2] || commit === refactorBase
      const previousCard = await load(join(baseline, 'src/dsl/cardData.ts'))
      assert.equal(ALL_REAL_RUNS.filter((run: { mode: string }) => run.mode === 'json').length, 32)
      assert.equal(ALL_REAL_RUNS.filter((run: { mode: string }) => run.mode === 'markdown').length, 51)
      for (const run of ALL_REAL_RUNS) {
        const label = `${commit} ${run.name}`
        let markdown: string
        let originalMarkdown: string
        if (run.mode === 'json') {
          const actual = await processArchivedResponse(run.output, run.description)
          const expected = previous.processResponse(run.output, run.description)
          // Сравниваем с историческими версиями без нового автоматического блока.
          const contactsSuffix = '\n## Контакты\n:::contacts\n:::\n'
          if (actual.autofix?.output.endsWith(contactsSuffix) && !expected.autofix?.output.endsWith(contactsSuffix)) {
            actual.autofix.output = actual.autofix.output.slice(0, -contactsSuffix.length)
          }
          if (usesDocumentModel) {
            assert.deepEqual(currentCounts(actual.model), currentCounts(expected.model), label)
            assert.deepEqual(currentCounts(actual.autofix), currentCounts(expected.autofix), label)
            if (commit === refactorBase) {
              const originalRun = await previous.generateSite({
                description: run.description, model: async () => ({ text: run.output }), deadlineMs: 120_000,
              })
              assert.equal(actual.outcome, originalRun.outcome, label)
            }
          }
          else assert.deepEqual(responseSummary(actual), responseSummary(expected), label)
          assert.equal(actual.autofix?.counts.errors, 0, label)
          assert.equal(actual.outcome, 'valid', label)
          markdown = actual.autofix!.output
          originalMarkdown = expected.autofix.output
        } else {
          markdown = extractHistoricalMarkdown(run.output)
          originalMarkdown = markdown
        }
        const damage = malformed.get(run.name)
        if (damage) {
          assert.throws(() => parseMarkdown(markdown), damage, label)
          continue
        }
        const document = parseMarkdown(markdown)
        if (commit === refactorBase) {
          const original = previousParser.parseMarkdown(originalMarkdown)
          assert.deepEqual(document, original, label)
          assert.deepEqual(toCardData(document), previousCard.toCardData(original), label)
        }
        const expected = usesDocumentModel
          ? rendered(previousCard.toCardData(previousParser.parseMarkdown(markdown)))
          : rendered(previousCard.toCardData(previousParser.parseDocument(markdown)).data)
        if (!usesDocumentModel && migratedPrimary[run.name]) expected.contacts.primary = migratedPrimary[run.name]
        assert.deepEqual(rendered(toCardData(document)), expected, label)
        assert.deepEqual(rendered(toCardData(parseMarkdown(serializeChecked(document)))), expected, label)
        const edited = { ...document, name: `${document.name} — тест` }
        const reopened = toCardData(parseMarkdown(serializeChecked(edited)))
        assert.deepEqual(rendered(reopened), { ...expected, name: edited.name }, label)
      }
      for (const output of ['', '{', '{}', '[]', '{"name":"X","sections":[{"type":"unknown"}]}']) {
        assert.deepEqual(responseSummary(await processArchivedResponse(output, 'Тест')), responseSummary(previous.processResponse(output, 'Тест')))
      }
    }
  } finally {
    rmSync(temp, { recursive: true, force: true })
  }
})

const example: DocumentJson = {
  name: '«Сайт»: #1',
  phone: '+79991234567',
  location: 'Москва',
  contacts: { whatsapp: '+79991234567', primary: 'whatsapp' },
  sections: [
    { type: 'text', title: '', content: '### Подзаголовок\n\n**Жирный** и ссылка https://example.com' },
    { type: 'table', title: 'Таблица', headers: ['Услуга'], rows: [['Тест']] },
    { type: 'cards', title: 'Карточки', items: [{ title: 'Карточка', tags: 'a, b', url: 'https://example.com' }] },
    { type: 'accordion', title: 'Вопросы', items: [{ title: 'Вопрос?', content: 'Ответ: да' }] },
    { type: 'code', title: 'Код', lang: 'js', code: 'const x = "::: | ##";\n  console.log(x)' },
    { type: 'services', title: 'Услуги', items: [{ title: 'Стрижка', price: 'от 500' }] },
    { type: 'hours', title: 'График', lines: ['пн–пт: 22:00–02:00', 'сб: круглосуточно', 'вс: выходной'] },
    { type: 'reviews', title: 'Отзывы', items: [{ text: 'Хорошо', rating: '5' }] },
    { type: 'amenities', title: 'Удобства', items: [{ key: 'parking' }] },
    { type: 'map', title: 'Карта', address: 'Москва, Ленина, 10' },
    { type: 'contacts', title: 'Контакты' },
  ],
}

test('все типы секций сохраняются при изменении модели и повторном открытии', () => {
  const open = (document: DocumentJson) => parseMarkdown(serializeChecked(document))
  const document = open(example)
  assert.deepEqual(document, example)
  document.name = 'Новое название: #2'
  document.sections.push({ type: 'text', title: 'Новый', content: 'Текст' })
  document.sections[1] = { type: 'table', title: 'Новая таблица', headers: ['А', 'Б'], rows: [['1', '2']] }
  document.sections.splice(2, 1)
  document.sections.push(document.sections.shift()!)
  assert.deepEqual(open(document), document)
  assert.equal(parseMarkdown('---\nname: Тест\nphone: +79991234567\n---\n').phone, example.phone)
})

test('обработка Markdown DSL от GigaChat сохраняет все одиннадцать типов секций', async () => {
  const model = parseDsl(convertStoredDsl({ dsl: null, document: {
    ...example, sections: example.sections.map((section) => ({ ...section, title: section.title || 'О сайте' })),
    address: 'ул. Ленина, 10', city: 'Москва',
  }, markdown: null })!).document
  const description = 'Сайт #1, Москва, ул. Ленина, 10. Телефон и WhatsApp +79991234567. Стрижка от 500 ₽. ' +
    'Работаем пн–пт 22:00–02:00, сб круглосуточно, вс выходной. Есть парковка. Отзыв: «Хорошо», оценка 5.'
  const result = await processResponse(JSON.stringify(model), description)
  assert.equal(result.outcome, 'success')
  assert.deepEqual(result.document, model)
  assert.equal(new Set(result.document.sections.map(({ type }) => type)).size, 11)
})

test('машинная дата отзыва подтверждается русской датой из описания', async () => {
  const description = 'Отзыв Ольги от 12 июля 2025 года: «Сделали проект за две недели». Оценку не ставила.'
  const result = await processResponse(JSON.stringify({
    name: 'Студия',
    sections: [{ type: 'reviews', title: 'Отзывы', items: [
      { text: 'Сделали проект за две недели', author: 'Ольга', date: '2025-07-12' },
    ] }],
  }), description)
  assert.equal(result.outcome, 'success')
  assert.deepEqual(result.document!.sections, [{
    type: 'reviews', title: 'Отзывы',
    items: [{ text: 'Сделали проект за две недели', author: 'Ольга', date: '2025-07-12' }],
  }])
})

test('известные ключи и алиасы удобств получают подпись, произвольное название сохраняется, неизвестный ключ не теряется', () => {
  assert.deepEqual(amenityDisplay({ key: 'sockets' }), { key: 'sockets', label: 'Розетки' })
  assert.deepEqual(amenityDisplay({ key: 'power_outlet', text: 'возле столиков' }), { key: 'sockets', label: 'Розетки', note: 'возле столиков' })
  assert.deepEqual(amenityDisplay({ key: 'power_outlets' }), { key: 'sockets', label: 'Розетки' })
  assert.deepEqual(amenityDisplay({ key: 'outlets' }), { key: 'sockets', label: 'Розетки' })
  assert.deepEqual(amenityDisplay({ key: 'card_payment' }), { key: 'card', label: 'Оплата картой' })
  assert.deepEqual(amenityDisplay({ key: 'card_payment', text: 'Принимаем оплату картой' }), { key: 'card', label: 'Оплата картой' })
  assert.deepEqual(amenityDisplay({ key: 'card', text: 'принимаем оплату картой.' }), { key: 'card', label: 'Оплата картой' })
  for (const text of ['Принимаем оплату картой от 300 ₽', 'Только по выходным', 'Комиссия 2%']) {
    assert.deepEqual(amenityDisplay({ key: 'card_payment', text }), { key: 'card', label: 'Оплата картой', note: text })
  }
  assert.equal(canonicalAmenityKey('dogs_allowed'), 'pets')
  assert.equal(isKnownAmenity('dogs_allowed'), true)
  assert.deepEqual(amenityDisplay({ key: 'dogs_allowed', text: 'можно с собакой' }), { key: 'pets', label: 'Можно с собакой' })
  assert.deepEqual(amenityDisplay({ key: 'dogs_allowed', text: 'только на веранде' }),
    { key: 'pets', label: 'Посещение с собакой', note: 'только на веранде' })
  assert.deepEqual(amenityDisplay({ key: 'power_outlets', text: 'розетки у столиков' }),
    { key: 'sockets', label: 'Розетки', note: 'у столиков' })
  assert.deepEqual(amenityDisplay({ key: 'terrace', text: 'летом' }), { key: 'terrace', label: 'Веранда', note: 'летом' })
  assert.deepEqual(amenityDisplay({ key: 'parking', text: 'парковка' }), { key: 'parking', label: 'Парковка' })
  assert.deepEqual(amenityDisplay({ key: 'Wi-Fi' }), { key: 'wifi', label: 'Wi-Fi' })
  assert.deepEqual(amenityDisplay({ key: 'wifi', text: 'бесплатный' }), { key: 'wifi', label: 'Wi-Fi', note: 'бесплатный' })
  const free = { key: 'Подставки для крупного формата', text: 'В мастерской' }
  assert.deepEqual(amenityDisplay(free), { key: free.key, label: free.key, note: 'В мастерской' })
  assert.deepEqual(amenityDisplay({ key: 'tool', text: 'Подставки' }), { key: 'tool', label: 'tool', note: 'Подставки' })
  assert.deepEqual(amenityDisplay({ key: 'tool' }), { key: 'tool', label: 'tool' })
  assert.deepEqual(amenityDisplay({ key: 'tool', text: 'tool' }), { key: 'tool', label: 'tool' })
})

test('неизвестный машинный ключ удобства даёт предупреждение, но не блокирует документ', async () => {
  const document: DocumentJson = {
    name: 'Тест',
    sections: [{ type: 'amenities', title: 'Удобства', items: [
      { key: 'wifi' }, { key: 'power_outlet' }, { key: 'unknown_key', text: 'уточнение' },
      { key: 'Подставки для крупного формата' }, { key: 'Wi-Fi' },
    ] }],
  }
  const diagnostics = validateDocument(document)
  assert.deepEqual(
    diagnostics.filter(({ code }) => code === 'amenity-unknown').map(({ severity, field, section }) => ({ severity, field, section })),
    [{ severity: 'warning', field: 'key', section: 0 }],
  )
  assert(!diagnostics.some(({ severity }) => severity === 'error'))
  assert.deepEqual(parseDsl(serializeDsl(document)).document, document)
  let calls = 0
  const result = await generateSite({
    description: 'Студия. Есть уточнение.',
    model: DEFAULT_MODEL,
    deadlineMs: 120_000,
    askGigaChat: async () => {
      calls++
      return { text: serializeDsl({ name: 'Студия', sections: [{ type: 'amenities', title: 'Удобства', items: [{ key: 'unknown_key', text: 'уточнение' }] }] }) }
    },
  })
  assert.equal(result.outcome, 'success')
  assert.equal(calls, 1)
  assert.equal(result.attempts.length, 1)
  assert(result.diagnostics.some(({ code, severity }) => code === 'amenity-unknown' && severity === 'warning'))
  assert.equal(result.diagnostics.some(({ severity }) => severity === 'error'), false)
  const run = buildGenerationRun(result, {
    runId: 'offline', userId: 'offline', siteId: null, model: DEFAULT_MODEL, business: null,
    prompt: 'Студия. Есть уточнение.', promptVersion: 'offline', promptBaseVersion: 'offline', params: {},
  })
  assert(run.attempts.some(({ stage, diagnostics }) => stage === 'autofix' &&
    diagnostics.some(({ code, severity }) => code === 'amenity-unknown' && severity === 'warning')))
})

test('power_outlet отображается как «Розетки» с тематической иконкой в HTML, JSON-LD и Markdown', async () => {
  const vite = await createServer({ root, server: { middlewareMode: true, ws: false } })
  try {
    const { resolveTheme } = await vite.ssrLoadModule('/src/lib/themeEngine.ts')
    const { exportHtml } = await vite.ssrLoadModule('/src/lib/exportHtml.tsx')
    for (const key of ['sockets', 'outlets', 'power_outlets', 'power_outlet']) {
      const document: DocumentJson = {
        name: 'Кофейня',
        sections: [{ type: 'amenities', title: 'Удобства', items: [{ key, text: 'возле столиков' }] }],
      }
      const { html } = exportHtml(document, resolveTheme(document))
      const body = html.split('<body class="md-export">')[1].replace(/<[^>]+>/g, '')
      assert.match(body, /Розетки\s*—\s*возле столиков/, key)
      assert(html.includes('M9 8v4M15 8v4'), key)
      assert(!html.includes('M20 6L9 17l-5-5'), key)
      const json = JSON.parse(/<script type="application\/ld\+json">([^<]+)<\/script>/.exec(html)![1])
      assert.deepEqual(json.amenityFeature.map(({ name, value }: { name: string; value: unknown }) => ({ name, value })), [
        { name: 'Розетки — возле столиков', value: 'возле столиков' },
      ], key)
      const markdown = documentToMarkdown(document)
      assert.match(markdown, /- Розетки — возле столиков/, key)
    }
    const unknown: DocumentJson = {
      name: 'Мастерская',
      sections: [{ type: 'amenities', title: 'Удобства', items: [{ key: 'unknown_key', text: 'уточнение' }, { key: 'Подставки' }] }],
    }
    const { html } = exportHtml(unknown, resolveTheme(unknown))
    const body = html.split('<body class="md-export">')[1].replace(/<[^>]+>/g, '')
    assert.match(body, /unknown_key — уточнение/)
    assert.match(body, /Подставки/)
    const json = JSON.parse(/<script type="application\/ld\+json">([^<]+)<\/script>/.exec(html)![1])
    assert.deepEqual(json.amenityFeature.map(({ name, value }: { name: string; value: unknown }) => ({ name, value })), [
      { name: 'unknown_key — уточнение', value: 'уточнение' },
      { name: 'Подставки', value: true },
    ])
    assert.match(documentToMarkdown(unknown), /- unknown\\_key — уточнение/)
  } finally {
    await vite.close()
  }
})

test('уточнения удобств одинаково видны в предпросмотре и HTML, исходные ключи сохраняются', async (t) => {
  const vite = await createServer({ root, server: { middlewareMode: true, ws: false } })
  t.after(() => vite.close())
  const { PreviewPane } = await vite.ssrLoadModule('/src/components/PreviewPane.tsx')
  const { resolveTheme } = await vite.ssrLoadModule('/src/lib/themeEngine.ts')
  const { exportHtml } = await vite.ssrLoadModule('/src/lib/exportHtml.tsx')
  const items = [
    { key: 'wifi', text: 'бесплатный' },
    { key: 'power_outlets', text: 'рядом со столиками' },
    { key: 'dogs_allowed', text: 'можно с собакой' },
    { key: 'card_payment', text: 'принимаем оплату картой' },
    { key: 'summer_terrace', text: 'Летняя веранда' },
    { key: 'unknown_key' },
  ]
  const document: DocumentJson = {
    name: 'Кофейня', sections: [{ type: 'amenities', title: 'Удобства', items }],
  }
  const resolved = resolveTheme(document)
  const preview = renderToStaticMarkup(createElement(PreviewPane, { data: document, resolved }))
  const exported = exportHtml(document, resolved).html
  const amenities = (html: string) => {
    const list = /<ul class="md-amenities"[^>]*>([\s\S]*?)<\/ul>/.exec(html)?.[1]
    assert(list)
    return Array.from(list.matchAll(/<li[^>]*>([\s\S]*?)<\/li>/g), (match) => match[1].replace(/<[^>]+>/g, ''))
  }
  assert.deepEqual(amenities(preview), [
    'Wi-Fi — бесплатный', 'Розетки — рядом со столиками', 'Можно с собакой', 'Оплата картой',
    'summer_terrace — Летняя веранда', 'unknown_key',
  ])
  assert.deepEqual(amenities(exported), amenities(preview))
  assert.deepEqual(parseDsl(serializeDsl(document)).document.sections, document.sections)
  assert.equal(validateDocument(document).filter(({ code }) => code === 'amenity-unknown').length, 2)

  const rentalDsl = `:::header
# Удобства
:::

:::amenities[Удобства]
- :amenity[wifi]{text="бесплатный"}
- :amenity[power_outlets]{text="рядом со столиками"}
- :amenity[dogs_allowed]{text="можно с собакой"}
- :amenity[card_payment]{text="принимаем оплату картой"}
- :amenity[sauna]{text="3000 ₽ за два часа"}
- :amenity[bike-rental]{text="Бесплатно, только в летний сезон"}
- :amenity[Детская комната]{text="Будни 17:00–21:00"}
- :amenity[Индивидуальные шкафчики]
:::`
  const rental = parseDsl(rentalDsl).document
  const rentalResolved = resolveTheme(rental)
  const expected = [
    'Wi-Fi — бесплатный', 'Розетки — рядом со столиками', 'Можно с собакой', 'Оплата картой',
    'Сауна — 3000 ₽ за два часа', 'Прокат велосипедов — Бесплатно, только в летний сезон',
    'Детская комната — Будни 17:00–21:00', 'Индивидуальные шкафчики',
  ]
  assert.deepEqual(amenities(renderToStaticMarkup(createElement(PreviewPane, { data: rental, resolved: rentalResolved }))), expected)
  assert.deepEqual(amenities(exportHtml(rental, rentalResolved).html), expected)
  assert.deepEqual(amenityDisplay({ key: 'bicycle', text: 'Бесплатно летом' }), {
    key: 'bike-rental', label: 'Прокат велосипедов', note: 'Бесплатно летом',
  })
  assert.deepEqual(parseDsl(serializeDsl(rental)).document.sections, rental.sections)
  assert.equal(validateDocument(rental).filter(({ code }) => code === 'amenity-unknown').length, 0)

  for (const [archive, expectedItems] of [
    ['md-card-recovery-live-control', [
      'Wi-Fi — только в домике «Семейный»', 'Парковка — бесплатная',
      'barbecue — общая мангальная зона, бесплатная',
    ]],
    ['md-card-v13-manual-seven', [
      'Парковка — бесплатная для всех гостей', 'bbq — общая мангальная зона, бесплатная',
      'pet_friendly — собаки до 10 кг, доплата 700 ₽ за весь период', 'Wi-Fi — только в домике «Семейный»',
    ]],
    ['md-card-v14-manual-seven', [
      'Парковка — Бесплатная парковка для всех гостей', 'grill — Общая бесплатная мангальная зона',
      'Гардероб — Место для хранения велосипедов', 'Wi-Fi — Доступен только в домике «Семейный»',
      'Посещение с животными — Можно с собаками до 10 кг, по предварительному согласованию',
      'bikes — Бесплатный прокат велосипедов в летний сезон',
    ]],
  ] as const) {
    const source = readFileSync(join(root, 'experiments', archive, '06-north-shore/final.md'), 'utf8')
    const archived = parseDsl(convertStoredDsl({ dsl: source, document: null, markdown: null })!).document
    const theme = resolveTheme(archived)
    const preview = renderToStaticMarkup(createElement(PreviewPane, { data: archived, resolved: theme }))
    assert.deepEqual(amenities(preview), expectedItems, archive)
    assert.deepEqual(amenities(exportHtml(archived, theme).html), expectedItems, archive)
    assert.deepEqual(parseDsl(serializeDsl(archived)).document, archived, archive)
  }
})

test('смешанные блоки переносятся без потери текста и соседних блоков', () => {
  const document = parseMarkdown('---\nname: Тест\n---\n## Раздел\nВступление\n:::services\ntitle: Стрижка\nprice: 500\n:::\n:::contacts\n:::\n')
  assert.deepEqual(document.sections.map(({ type }) => type), ['text', 'services', 'contacts'])
  assert.deepEqual(parseMarkdown(serializeChecked(document)), document)
})

test('строка текста с вертикальной чертой не становится заголовком таблицы', () => {
  const markdown = '---\nname: Тест\n---\n## Услуги\nТекст с A | B\n\n| Услуга | Цена |\n| --- | --- |\n| Стрижка | 500 |'
  const { sections } = parseMarkdown(markdown)
  assert.deepEqual(sections, [
    { type: 'text', title: 'Услуги', content: 'Текст с A | B' },
    { type: 'table', title: '', headers: ['Услуга', 'Цена'], rows: [['Стрижка', '500']] },
  ])
})

test('заголовок внутри Markdown-блока кода остаётся текстом', () => {
  const code = '```md\n## Пример\n| X | Y |\n| --- | --- |\n```'
  const { sections } = parseMarkdown(`---\nname: Тест\n---\n## Код\n${code}\n\n## После кода\nТекст`)
  assert.deepEqual(sections, [
    { type: 'text', title: 'Код', content: code },
    { type: 'text', title: 'После кода', content: 'Текст' },
  ])
})

test('разметка, меняющая структуру, и повреждённые документы отклоняются', () => {
  for (const section of [
    { type: 'text', title: 'Текст', content: 'Начало\n## Другой раздел\nТекст' },
    { type: 'code', title: 'Код', code: '::: \nТекст' },
    { type: 'table', title: 'Таблица', headers: ['A|B'], rows: [['1']] },
  ] satisfies DocumentJson['sections']) {
    assert.throws(() => serializeChecked({ name: 'Тест', sections: [section] }))
  }
  for (const markdown of [
    '---\nname: Тест\n',
    '---\nname: [Тест\n---\n',
    '---\nname: Тест\n---\n:::code\nнезакрытый блок',
    '---\nname: Тест\n---\n:::services\ntitle: А\ntitle: Б\n:::\n',
  ]) assert.throws(() => parseMarkdown(markdown))
})

test('поля внутри карты не подменяют заголовок и тип секции', () => {
  const header = '---\nname: Тест\n---\n## Адрес\n:::map\n'
  assert.throws(() => parseMarkdown(header + 'title: Подмена\n:::\n'))
  assert.throws(() => parseMarkdown(header + 'type: text\ncontent: Подмена\n:::\n'))
  assert.deepEqual(parseMarkdown(header + 'address: ул. Ленина, 10\n:::\n').sections,
    [{ title: 'Адрес', type: 'map', address: 'ул. Ленина, 10' }])
})

test('общие правила сообщают о неверных контактах и расписании, текстовый тариф допустим', () => {
  const diagnostics = validateDocument({
    name: 'Тест',
    sections: [
      { type: 'contacts', title: 'Контакты', phone: '42' },
      { type: 'hours', title: 'График', lines: ['понедельник: когда-нибудь'] },
      { type: 'services', title: 'Услуги', items: [{ title: 'Стрижка', price: 'дорого' }] },
    ],
  })
  for (const code of ['phone-format', 'hours-syntax']) {
    assert(diagnostics.some((issue) => issue.code === code), code)
  }
  // Текстовый тариф «дорого» допустим: раздел услуг не даёт предупреждений.
  assert(!diagnostics.some(({ section }) => section === 2))
  // @имя и ссылка на профиль — допустимые формы, ссылку строит рендер.
  for (const telegram of ['@valid_name', 'https://t.me/valid_name']) {
    const links = validateDocument({ name: 'Тест', sections: [{ type: 'contacts', title: 'Контакты', phone: '+7 999 123-45-67', telegram }] })
    assert(!links.some(({ code }) => code === 'contact-link'), telegram)
  }
})

test('пять шаблонов открываются, сохраняются и экспортируются во всех четырёх темах', async () => {
  const vite = await createServer({ root, server: { middlewareMode: true, ws: false } })
  try {
    const { TEMPLATES } = await vite.ssrLoadModule('/src/data/templates/index.ts')
    const { resolveTheme } = await vite.ssrLoadModule('/src/lib/themeEngine.ts')
    const { exportHtml } = await vite.ssrLoadModule('/src/lib/exportHtml.tsx')
    assert.equal(TEMPLATES.length, 5)
    for (const { document } of TEMPLATES) {
      const reloaded = parseMarkdown(serializeChecked(document))
      assert.deepEqual(rendered(toCardData(document)), rendered(toCardData(reloaded)))
      for (const theme of ['glass', 'minimal', 'noir', 'vercel']) {
        const { html } = exportHtml(document, resolveTheme(document, theme))
        assert.match(html, /<!DOCTYPE html>/i)
        assert.match(html, /<title>[^<]+<\/title>/)
      }
    }
  } finally {
    await vite.close()
  }
})

test('AI сохраняет существующую секцию контактов без дублирования', async () => {
  const sections = [{ type: 'contacts', title: 'Напишите мне', email: 'tutor@example.com' }]
  const result = await processResponse(JSON.stringify({
    name: 'Репетитор', sections,
  }), 'Репетитор. Почта tutor@example.com.')
  assert.equal(result.outcome, 'success')
  assert.deepEqual(result.document?.sections, sections)
})

test('AI не добавляет секцию контактов при отсутствии данных', async () => {
  const result = await processResponse(JSON.stringify({
    name: 'Репетитор', sections: [{ type: 'text', title: 'Занятия', content: 'Только онлайн.' }],
  }), 'Репетитор. Только онлайн.')
  assert.equal(result.outcome, 'success')
  assert.equal(result.document!.sections.some(({ type }) => type === 'contacts'), false)
})

test('AI не восстанавливает номер при запрете, отрицании или неоднозначности', async () => {
  const output = JSON.stringify({ name: 'Репетитор', sections: [] })
  for (const description of [
    'Репетитор. Публичный телефон: +7 999 123-45-67. Этот номер не публиковать.',
    'Репетитор. Публичный телефон: +7 999 123-45-67, звонить нельзя.',
    'Репетитор. Публичный телефон: +7 999 123-45-67. Телефон: +7 999 765-43-21.',
    'Репетитор. Телефон: +7 999 123-45-67.',
  ]) {
    const result = await processResponse(output, description)
    assert.equal(result.outcome, 'success')
    const document = result.document!
    assert.equal(document.sections.some(({ type }) => type === 'contacts'), false, description)
    assert.deepEqual(document.sections, [], description)
  }
})

test('удобство coffee не обещает чай, отсутствующий в документе', async () => {
  const vite = await createServer({ root, server: { middlewareMode: true, ws: false } })
  try {
    const { resolveTheme } = await vite.ssrLoadModule('/src/lib/themeEngine.ts')
    const { exportHtml } = await vite.ssrLoadModule('/src/lib/exportHtml.tsx')
    for (const text of ['Кофе для гостей', 'Чай для гостей', undefined]) {
      const item = text ? { key: 'coffee' as const, text } : { key: 'coffee' as const }
      const document: DocumentJson = {
        name: 'Барбершоп',
        sections: [{ type: 'amenities', title: 'Удобства', items: [item] }],
      }
      const reopened = parseDsl(serializeDsl(document)).document
      assert.deepEqual(reopened, document)
      assert.equal(reopened.sections[0].type, 'amenities')
      const { html } = exportHtml(document, resolveTheme(document))
      assert.match(html, /Напитки для гостей/)
      assert.doesNotMatch(html, /Кофе и чай для гостей/)
      if (text) assert(html.includes(text))
      else assert.doesNotMatch(html, /кофе|чай/iu)
    }
  } finally {
    await vite.close()
  }
})

test('Markdown участвует в экспорте текста, FAQ и кода с вложенной оградой', async () => {
  const vite = await createServer({ root, server: { middlewareMode: true, ws: false } })
  try {
    const { exportHtml } = await vite.ssrLoadModule('/src/lib/exportHtml.tsx')
    const { resolveTheme } = await vite.ssrLoadModule('/src/lib/themeEngine.ts')
    const document: DocumentJson = {
      name: 'Проверка Markdown',
      sections: [
        { type: 'text', title: 'О нас', content: '**Публичный факт**' },
        { type: 'accordion', title: 'FAQ', items: [{ title: 'Вопрос', content: '1. Первый пункт' }] },
        { type: 'code', title: 'Код', code: 'до\n```\nпосле\n' },
      ],
    }
    const { html } = exportHtml(document, resolveTheme(document))
    assert.match(html, /<strong[^>]*>Публичный факт<\/strong>/)
    assert.match(html, /<details[\s\S]*<ol>[\s\S]*<li>Первый пункт<\/li>/)
    assert.match(html, /до\n```\nпосле\n<\/span><\/code>/)
  } finally {
    await vite.close()
  }
})
