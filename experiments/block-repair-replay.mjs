import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { performance } from 'node:perf_hooks'
import { generateSite } from '../src/document/generation/generate.ts'
import { parseDsl, serializeDsl } from '../src/document/dsl.ts'
import { planBlockRepair } from '../src/document/generation/blockRepair.ts'

const [archive, baseline, sever, output] = process.argv.slice(2)
if (!output) throw new Error('Укажите каталог архивов, checkout f9e8dc6, журнал «Севера» и выходной каталог.')
const { generateSite: baseGenerate } = await import(pathToFileURL(resolve(baseline, 'src/document/generation/generate.ts')).href)
const read = (file) => JSON.parse(readFileSync(file, 'utf8'))
const sets = ['ffab83b-markdown-pilot', 'ffab83b-markdown-pilot-v2', 'md-card-3-release']
const archived = sets.flatMap((set) => {
  const dir = join(archive, set)
  return read(join(dir, 'manifest.json')).plan.map(({ id, case: scenario }) => ({
    id: set + '/' + id, description: scenario.description, expectedTypes: scenario.expectedTypes ?? [],
    privateMarkers: scenario.privateMarkers ?? [],
    rows: read(join(dir, 'records', id + '.json')).journal.rows,
  }))
})
const severRows = read(sever)
archived.push({
  id: 'sever', description: severRows[0].prompt, rows: severRows, privateMarkers: [],
  expectedTypes: ['services', 'hours', 'reviews', 'map', 'amenities'],
})

async function run(generate, strategy, description, replyFor) {
  const requested = []
  const start = performance.now()
  const result = await generate({
    model: 'GigaChat-3-Ultra', description, deadlineMs: 120_000, repairStrategy: strategy,
    askGigaChat: async (_, system, request) => {
      const reply = replyFor({ call: requested.length, system, request })
      requested.push({
        systemChars: system.length, requestChars: request.length,
        replyChars: reply?.text.length ?? null,
        tokensIn: reply?.tokensIn ?? null, tokensOut: reply?.tokensOut ?? null,
      })
      if (!reply) throw new Error('Совместимый записанный ответ отсутствует')
      return reply
    },
  })
  const dsl = result.document ? serializeDsl(result.document) : null
  return {
    outcome: result.outcome, failure: result.failureReason, requests: requested, elapsedLocalMs: performance.now() - start,
    dsl, diagnostics: result.attempts.map(({ decodeDiagnostics, document }) => ({
      decode: decodeDiagnostics, final: document?.diagnostics, fixed: document?.fixedCodes,
    })),
  }
}

const archivedResults = []
for (const scenario of archived) {
  const rows = scenario.rows.filter(({ stage, output }) => stage === 'model' && output)
  const replies = rows.map((row) => ({
    text: row.output, finishReason: row.finish_reason, tokensIn: row.tokens_in, tokensOut: row.tokens_out,
  }))
  const modes = []
  for (const [label, generate, strategy] of [
    ['f9e8dc6', baseGenerate, 'full'], ['A', generateSite, 'full'],
    ['B', generateSite, 'single'], ['C', generateSite, 'batch'],
  ]) {
    let unavailable = false
    const result = await run(generate, strategy, scenario.description, ({ call, request }) => {
      // Полный ответ из архива нельзя считать ответом на новый точечный запрос.
      const reply = call === 0 || !request.includes('Порядок блоков:') ? replies[call] : undefined
      if (!reply) unavailable = true
      return reply
    })
    modes.push({ label, unavailable, ...result,
      privateHits: scenario.privateMarkers.filter((marker) => result.dsl?.toLowerCase().includes(marker.toLowerCase())),
      missingTypes: scenario.expectedTypes.filter((type) =>
        !result.dsl || !parseDsl(result.dsl).document.sections.some((section) => section.type === type)),
    })
  }
  archivedResults.push({ id: scenario.id, modes })
}

const header = ':::header\nname: Лаборатория\n:::'
const text = ':::text[О работе]\nМакеты **из бумаги**.\n:::'
const table = ':::table[Каталог]\n| Вид | Цена |\n| --- | --- |\n| Модель | 260 ₽ |\n:::'
const services = ':::services[Работы]\n| Название | Цена | Длительность |\n| --- | --- | --- |\n| Сборка | 500 | 30 минут |\n:::'
const baselineBlocks = [header, text, table, services]
const canonical = parseDsl(serializeDsl(parseDsl(baselineBlocks.join('\n\n')).document)).parts
const description = 'Лаборатория. Макеты из бумаги. В каталоге модель за 260 рублей. Сборка — 500 рублей, 30 минут.'
const fixtures = [
  { id: 'one-block', broken: [header, text, table, services.replace('Длительность', 'Время')], targets: [3] },
  { id: 'two-blocks', broken: [header, text, table.replace(':::table[Каталог]', ':::table[Каталог]{bad="value"}'),
    services.replace('Длительность', 'Время')], targets: [2, 3] },
]
const syntheticResults = []
for (const fixture of fixtures) {
  for (const [label, strategy] of [['A', 'full'], ['B', 'single'], ['C', 'batch']]) {
    const source = fixture.broken.join('\n\n')
    const plan = planBlockRepair(source, description, strategy)
    const result = await run(generateSite, strategy, description, ({ call }) => ({
      text: call === 0 ? source : plan
        ? plan.groups[call - 1].targets.map(({ index }) => baselineBlocks[index]).join('\n\n')
        : baselineBlocks.map((part, index) => index === 1 ? part.replace('Макеты **из бумаги**.', 'Из бумаги делаем макеты.') : part).join('\n\n'),
      finishReason: 'stop',
    }))
    const parsed = result.dsl ? parseDsl(result.dsl) : null
    const facts = [
      parsed?.document.name === 'Лаборатория',
      /макеты.*из бумаги|из бумаги.*макеты/i.test(result.dsl ?? ''),
      /260 ₽/.test(result.dsl ?? ''),
      /500.*30 минут/.test(result.dsl ?? ''),
    ]
    const protectedBlocks = canonical.flatMap((block, index) => fixture.targets.includes(index) ? [] : [block])
    syntheticResults.push({ id: fixture.id, label, ...result, facts: facts.filter(Boolean).length,
      expectedFacts: facts.length, unchanged: protectedBlocks.filter((block) => parsed?.parts.includes(block)).length,
      protectedBlocks: protectedBlocks.length,
    })
  }
}
mkdirSync(output, { recursive: true })
writeFileSync(join(output, 'comparison.json'), JSON.stringify({ archivedResults, syntheticResults }, null, 2) + '\n')
for (const result of syntheticResults) {
  console.log(result.id, result.label, result.outcome, result.requests.length,
    result.requests.slice(1).reduce((sum, { systemChars, requestChars }) => sum + systemChars + requestChars, 0),
    result.unchanged + '/' + result.protectedBlocks, result.facts + '/' + result.expectedFacts)
}
