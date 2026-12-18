import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdtempSync, rmSync, symlinkSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { createServer } from 'vite'

const root = fileURLToPath(new URL('../', import.meta.url))
const baseline = '6712829893bbb5c53ea1f5b71e7b07acb44c46c0'
const temporary = mkdtempSync(join(tmpdir(), 'mdcard-refactor-'))
const date = '2026-12-18T10:00:00.000Z'
const context = {
  runId: 'offline-run', userId: 'offline-user', siteId: null, model: 'GigaChat-3-Ultra',
  business: null, prompt: 'Описание', promptVersion: 'offline', promptBaseVersion: 'offline',
  params: { temperature: 0.2, maxTokens: 4000 },
}

function readArchive(name) {
  const zip = join(root, 'experiments', `markdown-dsl-${name}-run.zip`)
  return Array.from({ length: 12 }, (_, index) => {
    const entry = String(index + 1).padStart(2, '0') + '-markdown.json'
    return JSON.parse(execFileSync('unzip', ['-p', zip, entry], { encoding: 'utf8' }))
  })
}

async function modules(directory) {
  const load = (file) => import(pathToFileURL(join(directory, 'src/document', file)).href)
  return {
    ...await load('dsl.ts'),
    ...await load('generation/generate.ts'),
    ...await load('generation/decode.ts'),
    ...await load('generation/journal.ts'),
    ...await load('generation/prompt.ts'),
    ...await import(pathToFileURL(join(directory, 'scripts/legacy/siteDsl.ts')).href),
  }
}

async function replay(driver, description, replies, systemPrompt) {
  const requests = []
  let elapsed = 0
  const result = await driver.generateSite({
    description, model: driver.DEFAULT_MODEL, systemPrompt, deadlineMs: 120_000,
    requestTimeoutMs: 90_000, minAttemptMs: 20_000, now: () => elapsed,
    async askGigaChat(model, prompt, request, timeout) {
      const expected = replies[requests.length]
      assert(expected, 'Лишняя попытка')
      requests.push({ model, prompt, request, timeout })
      elapsed += expected.latencyMs
      if (expected.reply) return structuredClone(expected.reply)
      if (!expected.reachedModel) {
        const reason = /429|busy/i.test(expected.error) ? 'busy' : 'unavailable'
        throw new driver.ModelNotReachedError(expected.error, reason)
      }
      throw new Error(expected.error)
    },
  })
  assert.equal(requests.length, replies.length)
  assert.equal(result.attempts.length, replies.length)
  return {
    requests,
    result,
    selected: result.attempts.findIndex(({ document }) => document?.value === result.document),
    journal: driver.buildGenerationRun
      ? driver.stampGenerationRun(driver.buildGenerationRun(result, context), date)
      : driver.generationRun(driver.logRows(result, context), date),
    dsl: result.document ? driver.serializeDsl(result.document) : null,
  }
}

function inspect(driver, source) {
  let parsed
  try {
    parsed = driver.parseDsl(source)
  } catch (error) {
    parsed = { error: error.message }
  }
  return {
    parsed,
    strict: driver.readDsl(source),
    recovery: driver.readDsl(source, true),
    decoded: driver.decodeModelDsl(source),
    recovered: driver.recoverModelDsl(source),
  }
}

function compareReplays(actual, expected, label) {
  const journal = { ...expected.journal, pipeline_version: 'mdcard-markdown-dsl-v12' }
  assert.deepEqual(actual, { ...expected, journal }, label)
  assert.equal(JSON.stringify(actual.journal), JSON.stringify(journal), label)
}

try {
  const tar = execFileSync('git', ['archive', baseline, 'src/document', 'scripts/legacy'], { cwd: root })
  execFileSync('tar', ['-xf', '-', '-C', temporary], { input: tar })
  symlinkSync(join(root, 'node_modules'), join(temporary, 'node_modules'), 'dir')
  const [old, current] = await Promise.all([modules(temporary), modules(root)])
  assert.equal(createHash('sha256').update(current.buildSystemPrompt()).digest('hex'),
    '1004bc1b52258cec1caeeb4933d5a176418dd515edc5ce0ffe1a71b342e8c50f')
  assert.deepEqual(current.GENERATION_PARAMS, old.GENERATION_PARAMS)
  assert.equal(current.DEFAULT_MODEL, old.DEFAULT_MODEL)

  const records = ['semantic-pair', 'independent-final'].flatMap(readArchive)
  const header = ':::header\n# Проверка\n:::'
  const reply = (text, finishReason = 'stop', latencyMs = 10) =>
    ({ reply: { text, finishReason }, latencyMs, reachedModel: true })
  const failed = (error, reachedModel = false) => ({ error, reachedModel, latencyMs: 7 })
  const fixtures = [
    ['Цена услуги 20 долларов', []],
    ['Обычное описание бизнеса', [failed('429 busy')]],
    ['Обычное описание бизнеса', [failed('unavailable')]],
    ['Обычное описание бизнеса', [failed('transport', true)]],
    ['Обычное описание бизнеса', [reply(header, 'blacklist')]],
    ['Обычное описание бизнеса', [reply(header + '\n\n:::contacts[X]', 'length')]],
    ['Обычное описание бизнеса', [reply('???', 'stop', 100_001)]],
    ['Обычное описание бизнеса', Array(2).fill(reply(':::header\nПодзаголовок\n:::'))],
  ]
  const sections = [
    ':::map[Адрес]{address="Площадь"}\n\nАбзац\n\nВторой абзац\n:::',
    ':::contacts[Связь]\n\n[Почта](mailto:info@example.invalid)\n:::',
    ':::hours[Часы]\n- Утро\n  - вложенный пункт\n:::',
    ':::hours[Часы]\n- [x] Утро\n:::',
    ':::services[Прайс]\n| Название | Цена |\n| --- | --- |\n| Хорошая строка | "" |\n| Короткая строка |\n| Ещё одна | 400 |\n:::',
    ':::services[Прайс]\n| Название | Цена | Цена |\n| --- | --- | --- |\n| Услуга | 300 | 400 |\n:::',
    ':::table[Таблица]\n| :empty[] |\n| --- |\n| |\n:::',
    ':::reviews[Отзывы]\n::review{author="А"}\n> Абзац\nЛенивое продолжение\n:::',
    ':::code[Код]{lang="js"}\n```js\nconst x = 1\n```\n:::',
  ]
  const sources = new Set([
    header, old.DSL_EXAMPLE, old.DSL_EXAMPLE.replaceAll('\n', '\r\n'),
    ':::header\n# Шапка\n\n::channels{phone="A" phone="B"}\n:::',
    ':::header\n# Шапка\n\n::channels{email="a@example.invalid"}\n\n- [Ссылка](https://example.invalid)\n:::',
    ...sections.map((section) => header + '\n\n' + section),
  ])
  const documents = []
  for (const [index, { description, result, dsl }] of records.entries()) {
    const expected = await replay(old, description, result.attempts, result.systemPrompt)
    const actual = await replay(current, description, result.attempts, result.systemPrompt)
    compareReplays(actual, expected, `Цепочка ${index + 1}`)
    assert.equal(actual.dsl, dsl)
    assert.deepEqual(JSON.parse(JSON.stringify(actual.result)), result)
    if (dsl) {
      sources.add(dsl)
      documents.push([old.parseDsl(dsl).document, current.parseDsl(dsl).document])
    }
    for (const { reply: response } of result.attempts) if (response) sources.add(response.text)
  }
  const archivedPrompt = old.buildSystemPrompt()
  for (const [description, replies] of fixtures) {
    compareReplays(await replay(current, description, replies, archivedPrompt), await replay(old, description, replies, archivedPrompt))
    for (const { reply: response } of replies) if (response) sources.add(response.text)
  }

  const archived = ['control-a041adc', 'independent', 'focused'].flatMap(readArchive)
  for (const { dsl } of archived) {
    const input = { dsl, document: null, markdown: null }
    const expected = old.convertStoredDsl(input)
    const actual = current.convertStoredDsl(input)
    assert(expected && actual)
    assert.equal(actual, expected)
    sources.add(actual)
    documents.push([old.parseDsl(expected).document, current.parseDsl(actual).document])
  }
  for (const source of sources) assert.deepEqual(inspect(current, source), inspect(old, source))

  if (process.argv.includes('--html')) {
    const vite = await createServer({ root, server: { middlewareMode: true, ws: false }, envDir: false })
    try {
      const { exportHtml } = await vite.ssrLoadModule('/src/lib/exportHtml.tsx')
      const { resolveTheme } = await vite.ssrLoadModule('/src/lib/themeEngine.ts')
      for (const [expected, actual] of documents) {
        assert.deepEqual(actual, expected)
        assert.equal(exportHtml(actual, resolveTheme(actual)).html, exportHtml(expected, resolveTheme(expected)).html)
      }
    } finally {
      await vite.close()
    }
  }
  console.log(JSON.stringify({ chains: records.length, fixtures: fixtures.length, sources: sources.size,
    legacy: archived.length, htmlWithJsonLd: process.argv.includes('--html') ? documents.length : 0 }))
} finally {
  rmSync(temporary, { recursive: true, force: true })
}
