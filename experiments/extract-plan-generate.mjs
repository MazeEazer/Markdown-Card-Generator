import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { resolve, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { buildSystemPrompt, getJsonSchema } from '../src/document/generation/prompt.ts'
import { createLiveExperiment, generateRecordedContext, readModelJson } from './extract-generate.mjs'

function fieldPaths(properties, prefix = '') {
  return Object.entries(properties ?? {}).flatMap(([key, schema]) => {
    if (key === 'type' || key === 'sections') return []
    const path = prefix + key
    const children = schema.properties ?? schema.items?.properties
    return children ? fieldPaths(children, path + '.') : [path]
  })
}

const { properties } = getJsonSchema()
const fields = Object.fromEntries([
  ['header', fieldPaths(properties)],
  ...properties.sections.items.oneOf.map(({ properties }) => [properties.type.const, fieldPaths(properties)]),
])

export const PLAN_PROMPT = `Подготовь план сайта по исходному описанию и извлечённым фактам. Верни только JSON-массив блоков: {"type":"header","title":"","entries":[{"field":"name","subject":"Название сайта","ids":["F01"],"content":"Точное содержимое поля"}]}. DSL не пиши.
Первой укажи header. Для каждого публичного идентификатора запланируй место с готовым содержимым. Не указывай private или unclear. Разметку проверяющего ты не получаешь. Повтори один и тот же subject для всех полей конкретной услуги, точки или отзыва. Цена, единица и условие относятся к одной услуге или точке, оценка — к конкретной цитате.
В services.items.price — только сумма без валюты, «от», диапазон или «бесплатно»; за час/сутки/человека и условия — в items.description. items.duration — только явно заданная длительность. Общее расписание — hours. Для разных точек, исключений, условной бесплатности и удобств без подходящего ключа используй text.content или table.rows. Не угадывай похожий ключ. Предпочитай точное содержимое подходящему на вид блоку.
Допустимые поля плана (из схем Zod):
${Object.entries(fields).map(([type, paths]) => type + ': ' + paths.join(', ')).join('\n')}`

export function preparePlan(scenario, extracted) {
  if (extracted.error || extracted.request !== 'Исходное описание бизнеса:\n' + scenario.description ||
      !Array.isArray(extracted.facts) || !extracted.facts.length) throw Error(`Неподходящая архивная запись ${scenario.id}`)
  const facts = extracted.facts.map(({ subject, statement, visibility }, index) => {
    if (typeof subject !== 'string' || typeof statement !== 'string' || !['public', 'private', 'unclear'].includes(visibility)) {
      throw Error(`Неверный архивный факт ${scenario.id}/${index + 1}`)
    }
    return { id: 'F' + String(index + 1).padStart(2, '0'), subject, statement, visibility }
  })
  const request = 'Исходное описание:\n' + scenario.description + '\n\nИзвлечённые факты:\n' + JSON.stringify(facts, null, 2)
  return { facts, system: PLAN_PROMPT, request }
}

export function inspectPlan(raw, facts) {
  const publicIds = new Set(facts.filter(({ visibility }) => visibility === 'public').map(({ id }) => id))
  const covered = new Set()
  const errors = []
  let blocks
  try { blocks = readModelJson(raw) } catch { blocks = null }
  if (!Array.isArray(blocks) || blocks[0]?.type !== 'header') {
    return { errors: ['Ожидается список блоков, начиная с header.'], missing: [...publicIds], covered: [] }
  }
  for (const [index, block] of blocks.entries()) {
    if (!block || typeof block.title !== 'string' || !Object.hasOwn(fields, block.type) ||
        (index > 0 && block.type === 'header') || !Array.isArray(block.entries)) {
      errors.push(`Блок №${index + 1}: неверная форма или тип.`)
      continue
    }
    for (const entry of block.entries) {
      if (!entry || !fields[block.type].includes(entry.field) ||
          typeof entry.subject !== 'string' || !entry.subject.trim() ||
          typeof entry.content !== 'string' || !entry.content.trim() ||
          !Array.isArray(entry.ids) || !entry.ids.length) {
        errors.push(`Блок №${index + 1}: неверное поле или пустая запись.`)
        continue
      }
      if (!entry.ids.every((id) => publicIds.has(id))) {
        errors.push(`Блок №${index + 1}: закрытый или неизвестный идентификатор.`)
        continue
      }
      for (const id of entry.ids) covered.add(id)
    }
  }
  if (!errors.length && !blocks[0].entries.some(({ field }) => field === 'name')) {
    errors.push('В шапке не запланировано поле name.')
  }
  return { errors, covered: [...covered], missing: [...publicIds].filter((id) => !covered.has(id)),
    blocks: errors.length ? undefined : blocks.map(({ type, title, entries }) => ({
      type, title, entries: entries.map(({ field, subject, ids, content }) => ({ field, subject, ids, content })),
    })) }
}

export async function runExtractPlanGenerate(scenario, extracted, ask, onPlan = () => {}) {
  const prepared = preparePlan(scenario, extracted)
  let reply
  let checked
  try {
    reply = await ask('plan', prepared.system, prepared.request, 55_000)
    if (['length', 'blacklist'].includes(reply.finishReason)) throw Error('Неполный ответ Plan.')
    checked = inspectPlan(reply.text, prepared.facts)
  } catch (error) {
    checked = { errors: [String(error)], missing: prepared.facts.filter(({ visibility }) => visibility === 'public').map(({ id }) => id), covered: [] }
  }
  const plan = { ...prepared, reply, ...checked }
  await onPlan(plan)
  const generation = await generateRecordedContext(scenario.description, ask, (original) => [
    original,
    'Оригинальное описание имеет приоритет. Не публикуй private и unclear. Извлечение и план — вспомогательные сведения, не формат сайта. Не выводи идентификаторы.',
    'Извлечённые факты:\n' + JSON.stringify(plan.facts, null, 2),
    ...(plan.blocks ? ['План:\n' + JSON.stringify(plan.blocks, null, 2)] : ['План непригоден. Используй описание и факты.']),
    ...(plan.missing.length ? ['В плане нет публичных ' + plan.missing.join(', ') + '. Сверь и восполни по оригиналу.'] : []),
  ].join('\n\n'))
  return { id: scenario.id, plan, generation }
}

async function main() {
  const [criteria, archive, out, mode] = (globalThis.Deno?.args ?? process.argv.slice(2))
  if (!criteria || !archive || !out || (mode !== undefined && mode !== '--live')) {
    throw Error('Укажите критерии, каталог Extract, новый каталог и при согласованном сетевом запуске --live.')
  }
  const read = async (file) => JSON.parse(await readFile(file, 'utf8'))
  const scenarios = await read(criteria)
  if (scenarios.length !== 6 || new Set(scenarios.map(({ id }) => id)).size !== 6 ||
      scenarios.some(({ id, description, facts }) => !/^0[1-6]$/.test(id) || typeof description !== 'string' || !Array.isArray(facts)) ||
      scenarios.reduce((total, { facts }) => total + facts.length, 0) !== 36) throw Error('Ожидаются 6 сценариев и 36 групп.')
  const saved = await Promise.all(scenarios.map(async (scenario) => {
    const extracted = await read(join(archive, scenario.id + '-extract.json'))
    return { scenario, extracted, prepared: preparePlan(scenario, extracted) }
  }))
  const write = (name, value) => writeFile(join(out, name), JSON.stringify(value, null, 2) + '\n', { mode: 0o600 })
  const live = mode ? await createLiveExperiment(out, write, 12) : null
  if (!live) await mkdir(out, { mode: 0o700 })
  await write('criteria.json', scenarios)
  for (const { scenario, extracted, prepared } of saved) {
    const id = scenario.id
    await write(id + '-extract.json', extracted)
    if (!live) {
      await write(id + '-prepared.json', { ...prepared, generateSystem: buildSystemPrompt() })
      continue
    }
    const result = await runExtractPlanGenerate(scenario, extracted,
      (stage, system, request, timeout) => live.ask(id + '-' + stage, system, request, timeout),
      (plan) => write(id + '-plan.json', plan))
    await write(id + '.json', result)
    if (result.generation.dsl) await writeFile(join(out, id + '.md'), result.generation.dsl, { mode: 0o600 })
    await write('budget.json', live.usage())
    console.log(id, result.plan.covered.length, result.plan.missing.length, result.generation.outcome)
  }
  if (!live) console.log('Подготовлены шесть сценариев из архива Extract. POST: 0.')
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) await main()
