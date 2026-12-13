import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, mkdirSync, rmSync, symlinkSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { test } from 'node:test'
import { createServer } from 'vite'
import { z } from 'zod'
import { toCardData } from '../scripts/legacy/cardData.ts'
import { DEFAULT_MODEL, GENERATION_PARAMS, MAX_ATTEMPTS, generateSite } from '../src/document/generation/generate.ts'
import type { Diagnostic } from '../src/document/validate.ts'
import { countDiagnostics } from '../src/document/generation/journal.ts'
import { buildSystemPrompt, getJsonSchema } from '../src/document/generation/prompt.ts'
import { parseMarkdown } from '../scripts/legacy/parser.ts'
import { serializeChecked } from '../scripts/legacy/serialize.ts'
import { validateDocument } from '../src/document/validate.ts'
import { documentSchema, type DocumentJson } from '../src/document/schema/document.ts'
import { serializeDsl } from '../src/document/dsl.ts'
import { amenityDisplay } from '../src/document/schema/amenities.ts'
import { BUSINESS_NAMES } from '../src/document/schema/header.ts'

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
  return summarizeResponse(output, result)
}

function summarizeResponse(output: string, result: Awaited<ReturnType<typeof generateSite>>) {
  const attempt = result.attempts[0]
  const stage = (text: string, diagnostics: Diagnostic[]) => ({
    output: text, diagnostics, counts: countDiagnostics(diagnostics),
  })
  const model = stage(output, attempt.decodeDiagnostics ?? [])
  if (!attempt.document) {
    return { ok: false, outcome: result.failureReason ?? result.outcome, model, autofix: null }
  }
  const { value, diagnostics, fixedCodes } = attempt.document
  return { ok: true, outcome: result.outcome, model, autofix: { ...stage(serializeChecked(value), diagnostics), fixedCodes } }
}

function responseSummary(result: Awaited<ReturnType<typeof processResponse>>) {
  return {
    ok: result.ok,
    output: result.autofix?.output,
    raw: result.model.output,
    modelCodes: result.model.diagnostics.map(({ code }) => code).sort(),
    fixedCodes: result.autofix?.fixedCodes,
    counts: result.autofix?.counts,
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
  assert(base.includes('Справочник полей'))
  for (const business of BUSINESS_NAMES) {
    const prompt = buildSystemPrompt({ business })
    assert(prompt.includes(`(business: ${business}).`))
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
    const processArchivedResponse = async (output: string, description: string) => summarizeResponse(output, await archived.generateSite({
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
      const schemaShape = (schema: unknown) => JSON.stringify(normalizeAmenitiesSchema(schema), (key, value) => key === 'description' && typeof value === 'string' ? undefined : value)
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
            assert.deepEqual(actual.model, expected.model, label)
            assert.deepEqual(actual.autofix, expected.autofix, label)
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
  const { location: _location, ...model } = { ...example, sections: example.sections.map((section) => ({ ...section, title: section.title || 'О сайте' })), address: 'ул. Ленина, 10', city: 'Москва' }
  const description = 'Сайт #1, Москва, ул. Ленина, 10. Телефон и WhatsApp +79991234567. Стрижка от 500 ₽. ' +
    'Работаем пн–пт 22:00–02:00, сб круглосуточно, вс выходной. Есть парковка. Отзыв: «Хорошо», оценка 5.'
  const result = await processResponse(JSON.stringify(model), description)
  assert.equal(result.autofix?.counts.errors, 0, JSON.stringify(result.model.diagnostics))
  assert.deepEqual(
    parseMarkdown(result.autofix!.output).sections.map(({ type }) => type),
    example.sections.map(({ type }) => type),
  )
})

test('постобработка сохраняет бесплатную цену и явно указанную оценку рядом с отзывом', async () => {
  const output = JSON.stringify({ name: 'Студия', sections: [
    { type: 'services', title: 'Услуги', items: [{ title: 'Консультация', price: 'бесплатно' }] },
    { type: 'reviews', title: 'Отзывы', items: [{ text: 'Хорошо', rating: '5' }, { text: 'Удобно', rating: '4' }] },
  ] })
  const description = 'Консультация бесплатно. Отзыв: «Хорошо», оценка 5. Отзыв: «Удобно», оценка 4.'
  const run = async (source: string) => {
    const result = await processResponse(output, source)
    assert.equal(result.autofix?.counts.errors, 0)
    return parseMarkdown(result.autofix!.output).sections
  }

  assert.deepEqual(await run(description), JSON.parse(output).sections)
  assert.deepEqual((await run(description.replace('оценка 4.', 'оценка 4.5.'))).at(-1), {
    type: 'reviews', title: 'Отзывы', items: [{ text: 'Хорошо', rating: '5' }, { text: 'Удобно' }],
  })
  assert.deepEqual((await run(description.replace('оценка 4.', '4 визита.'))).at(-1), {
    type: 'reviews', title: 'Отзывы', items: [{ text: 'Хорошо', rating: '5' }, { text: 'Удобно' }],
  })
  assert.deepEqual((await run(description.replace('оценка 4.', 'оценка 3.'))).at(-1), {
    type: 'reviews', title: 'Отзывы', items: [{ text: 'Хорошо', rating: '5' }, { text: 'Удобно' }],
  })
})

test('машинная дата отзыва подтверждается русской датой из описания', async () => {
  const description = 'Отзыв Ольги от 12 июля 2025 года: «Сделали проект за две недели». Оценку не ставила.'
  const result = await processResponse(JSON.stringify({
    name: 'Студия',
    sections: [{ type: 'reviews', title: 'Отзывы', items: [
      { text: 'Сделали проект за две недели', author: 'Ольга', date: '2025-07-12' },
    ] }],
  }), description)
  assert.equal(result.outcome, 'valid')
  assert.deepEqual(parseMarkdown(result.autofix!.output).sections, [{
    type: 'reviews', title: 'Отзывы',
    items: [{ text: 'Сделали проект за две недели', author: 'Ольга', date: '2025-07-12' }],
  }])
})

test('завершающая точка не меняет подтверждение цитаты, автора и оценки', async () => {
  const text = 'Быстро починил ноутбук, всё объяснил'
  for (const [sourceQuote, modelQuote] of [[text, text + '.'], [text + '.', text]]) {
    const confirmed = { text: modelQuote, author: 'Алексей', rating: '5' }
    const result = await processResponse(JSON.stringify({
      name: 'Мастер', sections: [{ type: 'reviews', title: 'Отзывы', items: [
        confirmed,
        { text: modelQuote, author: 'Павел', rating: '4' },
        { ...confirmed, text: 'Быстро починил ноутбук.' },
        { ...confirmed, text: 'Медленно починил ноутбук, всё объяснил.' },
        { ...confirmed, text: 'Привёз новый ноутбук.' },
      ] }],
    }), `Отзыв от Алексея: «${sourceQuote}», оценка 5.`)
    assert.equal(result.outcome, 'valid')
    assert.deepEqual(parseMarkdown(result.autofix!.output).sections, [
      { type: 'reviews', title: 'Отзывы', items: [confirmed, { text: modelQuote }] },
    ])
  }
})

test('удобства подтверждаются перечнем и зоной ожидания, с учётом отрицаний', async () => {
  const items = ['wifi', 'coffee', 'parking', 'waiting'].map((key) => ({ key }))
  const output = JSON.stringify({ name: 'Кофейня', sections: [{ type: 'amenities', title: 'Удобства', items }] })
  const keys = async (description: string) => {
    const result = await processResponse(output, description)
    assert.equal(result.autofix?.counts.errors, 0)
    const section = parseMarkdown(result.autofix!.output).sections.find(({ type }) => type === 'amenities')
    return section?.items.map(({ key }) => key) ?? []
  }
  assert.deepEqual(await keys('Есть бесплатный Wi-Fi, кофе и парковка'), ['wifi', 'coffee', 'parking'])
  assert.deepEqual(await keys('Есть зона ожидания с кофе и вайфаем'), ['wifi', 'coffee', 'waiting'])
  assert.deepEqual(await keys('Продаём кофе и выпечку. Вайфая нет, парковки нет.'), [])
  assert.deepEqual(await keys('Нет зоны ожидания с кофе и вайфаем. Нет бесплатного Wi-Fi, кофе и парковки.'), [])
  assert.deepEqual(await keys('Есть бесплатный Wi-Fi. Кофе и парковка.'), ['wifi', 'parking'])
})

test('частые машинные ключи и произвольные удобства сохраняются с общей иконкой', async () => {
  const keys = ['sockets', 'wardrobe', 'shower', 'ac'].map((key) => ({ key }))
  const terrace = { key: 'terrace', text: 'летом' }
  const free = { key: 'Подставки для крупного формата', text: 'В мастерской' }
  const output = JSON.stringify({
    name: 'Кофейня',
    sections: [{ type: 'amenities', title: 'Удобства', items: [keys[0], terrace, { key: 'visit' }, ...keys.slice(1), free] }],
  })
  const description = 'Кофейня. Есть веранда летом, внутри 14 посадочных мест, Wi-Fi и розетки. ' +
    'Есть гардероб, душ и кондиционер. В мастерской есть подставки для крупного формата.'
  const result = await processResponse(output, description)
  assert.equal(result.autofix?.counts.errors, 0)
  const section = parseMarkdown(result.autofix!.output).sections.find(({ type }) => type === 'amenities')
  assert.deepEqual(section?.items, [
    { key: 'sockets' }, { key: 'terrace', text: 'летом' }, { key: 'wardrobe' }, { key: 'shower' }, { key: 'ac' },
    free,
  ])
  // Известные и частые ключи получают подпись и иконку, произвольное — свой текст.
  assert.deepEqual(amenityDisplay({ key: 'sockets' }), { key: 'sockets', label: 'Розетки' })
  assert.deepEqual(amenityDisplay({ key: 'terrace', text: 'летом' }), { key: 'terrace', label: 'Веранда', note: 'летом' })
  assert.deepEqual(amenityDisplay({ key: 'parking', text: 'парковка' }), { key: 'parking', label: 'Парковка' })
  assert.deepEqual(amenityDisplay(free), { key: free.key, label: free.key, note: 'В мастерской' })
  assert.deepEqual(amenityDisplay({ key: 'tool', text: 'Подставки' }), { key: 'tool', label: 'Подставки' })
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
    name: 'Тест', phone: '42', contacts: { primary: 'email' },
    sections: [
      { type: 'hours', title: 'График', lines: ['понедельник: когда-нибудь'] },
      { type: 'services', title: 'Услуги', items: [{ title: 'Стрижка', price: 'дорого' }] },
    ],
  })
  for (const code of ['phone-format', 'primary-unknown', 'hours-syntax']) {
    assert(diagnostics.some((issue) => issue.code === code), code)
  }
  assert(!diagnostics.some(({ code }) => code === 'price-not-number'))
  // @имя и ссылка на профиль — допустимые формы, ссылку строит рендер.
  for (const telegram of ['@valid_name', 'https://t.me/valid_name']) {
    const links = validateDocument({ name: 'Тест', phone: '+7 999 123-45-67', contacts: { telegram }, sections: [] })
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

test('AI добавляет секцию контактов репетитора, Markdown проходит Round Trip', async () => {
  const description = 'Репетитор по информатике. Преподаю с 2020 года. Индивидуально и в парах. 1500р индивидуально и 1300 в паре. Для связи телеграм @javascriptiser. Скидка 20% в сентябре на первый месяц. Только онлайн'
  const result = await processResponse(JSON.stringify({
    name: 'Репетитор по информатике',
    contacts: { telegram: 'javascriptiser', primary: 'telegram' },
    sections: [
      { type: 'text', title: 'Обо мне', content: 'Преподаю с 2020 года. Только онлайн.' },
      { type: 'services', title: 'Занятия', items: [
        { title: 'Индивидуально', price: '1500' }, { title: 'В паре', price: '1300' },
      ] },
      { type: 'text', title: 'Скидка', content: 'Скидка 20% в сентябре на первый месяц.' },
    ],
  }), description)
  assert.equal(result.outcome, 'valid')
  assert(result.autofix)
  const document = parseMarkdown(result.autofix.output)
  assert.deepEqual(validateDocument(document), [])
  assert.deepEqual(document.contacts, { telegram: 'javascriptiser', primary: 'telegram' })
  assert.deepEqual(document.sections.at(-1), { type: 'contacts', title: 'Контакты' })
  assert.deepEqual(parseMarkdown(serializeChecked(document)), document)
})

test('AI сохраняет существующую секцию контактов без дублирования', async () => {
  const sections = [{ type: 'contacts', title: 'Напишите мне' }]
  const result = await processResponse(JSON.stringify({
    name: 'Репетитор', contacts: { email: 'tutor@example.com' }, sections,
  }), 'Репетитор. Почта tutor@example.com.')
  assert.equal(result.outcome, 'valid')
  assert.deepEqual(parseMarkdown(result.autofix!.output).sections, sections)
})

test('AI не добавляет секцию контактов при отсутствии данных', async () => {
  const result = await processResponse(JSON.stringify({
    name: 'Репетитор', sections: [{ type: 'text', title: 'Занятия', content: 'Только онлайн.' }],
  }), 'Репетитор. Только онлайн.')
  assert.equal(result.outcome, 'valid')
  assert.equal(parseMarkdown(result.autofix!.output).sections.some(({ type }) => type === 'contacts'), false)
})

test('AI не добавляет секцию контактов после удаления неподтверждённых данных', async () => {
  const result = await processResponse(JSON.stringify({
    name: 'Репетитор', contacts: { telegram: 'javascriptiser', primary: 'telegram' },
    sections: [{ type: 'text', title: 'Занятия', content: 'Только онлайн.' }],
  }), 'Репетитор. Только онлайн.')
  assert.equal(result.outcome, 'valid')
  assert(result.autofix?.fixedCodes.includes('ungrounded-contact'))
  const document = parseMarkdown(result.autofix.output)
  assert.equal(document.contacts, undefined)
  assert.equal(document.sections.some(({ type }) => type === 'contacts'), false)
})

test('AI восстанавливает явно публичный телефон и сохраняет текстовые условия', async () => {
  const sections = [{ type: 'text', title: 'Условия', content: 'Скидка 20% при оплате первого месяца в сентябре.' }]
  const result = await processResponse(JSON.stringify({ name: 'Репетитор', sections }),
    'Репетитор. Скидка 20% при оплате первого месяца в сентябре. Публичный телефон: 8 (999) 123-45-67.')
  assert.equal(result.outcome, 'valid')
  assert(result.autofix?.fixedCodes.includes('phone-restored'))
  const document = parseMarkdown(result.autofix.output)
  assert.equal(document.phone, '+7 999 123-45-67')
  assert.deepEqual(document.sections, [...sections, { type: 'contacts', title: 'Контакты' }])
  assert.deepEqual(parseMarkdown(serializeChecked(document)), document)
})

test('WhatsApp по тому же номеру сохраняется вместе с телефоном', async () => {
  const description = 'Мастер маникюра. Телефон для записи +7 912 345-67-89, есть WhatsApp по тому же номеру.'
  const output = JSON.stringify({
    name: 'Маникюр', phone: '+7 912 345-67-89',
    contacts: { whatsapp: '+7 912 345-67-89', primary: 'whatsapp' }, sections: [],
  })
  const result = await processResponse(output, description)
  assert.equal(result.outcome, 'valid')
  const document = parseMarkdown(result.autofix!.output)
  assert.equal(document.phone, '+7 912 345-67-89')
  assert.deepEqual(document.contacts, { whatsapp: '+7 912 345-67-89', primary: 'whatsapp' })
  const alien = await processResponse(JSON.stringify({
    name: 'Маникюр', phone: '+7 912 345-67-89',
    contacts: { whatsapp: '+7 999 000-00-00', primary: 'whatsapp' }, sections: [],
  }), description)
  assert.equal(parseMarkdown(alien.autofix!.output).contacts, undefined)
})

test('ремонт не теряет подтверждённые телефон и WhatsApp', async () => {
  const description = 'Мастер маникюра. Телефон для записи +7 912 345-67-89, есть WhatsApp по тому же номеру.'
  const first = ':::header\nname: Маникюр\nphone: "+7 912 345-67-89"\ncontacts:\n  whatsapp: "+7 912 345-67-89"\n:::\n\n' +
    ':::table[Цены]\n| Услуга | Цена |\n| --- | --- |\n| Маникюр |\n:::'
  const repaired = ':::header\nname: Маникюр\n:::\n\n:::text[О мастере]\nМаникюр по записи\n:::'
  const replies = [first, 'Не могу исправить.', 'Тоже не могу.', repaired]
  const result = await generateSite({
    description, model: DEFAULT_MODEL, deadlineMs: 120_000,
    askGigaChat: async () => ({ text: replies.shift()! }),
  })
  assert.equal(result.outcome, 'valid')
  assert(result.attempts.at(-1)?.document?.fixedCodes.includes('contact-preserved'))
  const document = parseMarkdown(serializeChecked(result.document!))
  assert.equal(document.phone, '+7 912 345-67-89')
  assert.equal(document.contacts?.whatsapp, '+7 912 345-67-89')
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
    assert.equal(result.outcome, 'valid')
    const document = parseMarkdown(result.autofix!.output)
    assert.equal(document.phone, undefined, description)
    assert.deepEqual(document.sections, [], description)
  }
})

test('личный адрес удаляется из шапки, карты, текста и закодированной ссылки', async () => {
  const description = 'Барбершоп Борода в Самаре. Адрес не публиковать: ул. Садовая, 12. Телефон +7 999 123-45-67.'
  const output = JSON.stringify({
    name: 'Борода', address: 'ул. Садовая, 12', city: 'Самара', phone: '+79991234567',
    links: [{ label: 'Карта', url: 'https://example.com/Садовая+12' }],
    sections: [
      { type: 'text', title: 'О нас', content: 'Встречаем на Садовой, 12.\nМужские стрижки.' },
      { type: 'map', title: 'Карта', address: 'ул. Садовая, 12' },
      { type: 'cards', title: 'Карточки', items: [{ title: 'Стрижки', url: 'https://example.com/%D0%A1%D0%B0%D0%B4%D0%BE%D0%B2%D0%B0%D1%8F+12' }] },
    ],
  })
  const result = await processResponse(output, description)
  assert.equal(result.outcome, 'valid')
  assert(result.autofix?.fixedCodes.includes('private-address-hidden'))
  const document = parseMarkdown(result.autofix.output)
  assert.equal(document.address, undefined)
  assert.deepEqual(document.sections, [
    { type: 'text', title: 'О нас', content: 'Мужские стрижки.' },
    { type: 'cards', title: 'Карточки', items: [{ title: 'Стрижки' }] },
    { type: 'contacts', title: 'Контакты' },
  ])
  assert.equal(document.phone, '+7 999 123-45-67')
})

test('цифры телефона не подтверждают цену, длительность и произвольные часы', async () => {
  const description = 'В Самаре, телефон +7 999 123-45-67. Стрижка 1 500 ₽, полчаса. Каждый день с 10:30 до 20:00.'
  const output = JSON.stringify({
    name: 'Борода', phone: '+79991234567', contacts: { whatsapp: '+79991234567' },
    sections: [
      { type: 'services', title: 'Услуги', items: [
        { title: 'Стрижка', price: '1500', duration: '30 мин' },
        { title: 'Борода', price: '999', duration: '75 мин' },
      ] },
      { type: 'hours', title: 'График', lines: ['ежедневно: 10:30–20:00'] },
      { type: 'hours', title: 'Выдуманный график', lines: ['ежедневно: 10:45–20:00'] },
    ],
  })
  const result = await processResponse(output, description)
  assert.equal(result.outcome, 'valid')
  const document = parseMarkdown(result.autofix!.output)
  assert.deepEqual(document.sections[0], {
    type: 'services', title: 'Услуги', items: [
      { title: 'Стрижка', price: '1500', duration: '30 мин' }, { title: 'Борода' },
    ],
  })
  assert.deepEqual(document.sections.slice(1).map(({ title }) => title), ['График', 'Контакты'])
  assert.equal(document.contacts?.whatsapp, undefined)
})

test('подтверждённое условие остаётся, выдуманное условие и отзыв удаляются', async () => {
  const description = 'Работаем по предварительной записи. Скидок нет. Отзыв Анны: «Отлично», оценка 5.'
  const output = JSON.stringify({
    name: 'Борода',
    sections: [
      { type: 'text', title: 'Условия', content: 'Работаем по записи. Действует скидка. Гарантия результата.' },
      { type: 'reviews', title: 'Отзывы', items: [
        { text: 'Отлично', author: 'Анна', rating: '5' },
        { text: 'Очень хорошо', author: 'Павел', rating: '5' },
      ] },
    ],
  })
  const result = await processResponse(output, description)
  assert.equal(result.outcome, 'valid')
  assert.deepEqual(parseMarkdown(result.autofix!.output).sections, [
    { type: 'text', title: 'Условия', content: 'Работаем по записи.' },
    { type: 'reviews', title: 'Отзывы', items: [{ text: 'Отлично', author: 'Анна', rating: '5' }] },
  ])
})

test('удобство coffee не обещает чай, отсутствующий в документе', async () => {
  const vite = await createServer({ root, server: { middlewareMode: true, ws: false } })
  try {
    const { resolveTheme } = await vite.ssrLoadModule('/src/lib/themeEngine.ts')
    const { exportHtml } = await vite.ssrLoadModule('/src/lib/exportHtml.tsx')
    for (const text of ['Кофе для гостей', 'Чай для гостей', undefined]) {
      const item = text ? { key: 'coffee' as const, text } : { key: 'coffee' as const }
      const document: DocumentJson = {
        name: 'Барбершоп', business: 'barbershop',
        sections: [{ type: 'amenities', title: 'Удобства', items: [item] }],
      }
      const reopened = parseMarkdown(serializeChecked(document))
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
