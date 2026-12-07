import { createHash } from 'node:crypto'
import { mkdir, readFile, readdir, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseDsl, serializeDsl } from '../src/document/dsl.ts'
import { generateSite } from '../src/document/generation/generate.ts'
import { validateDocument } from '../src/document/validate.ts'
import { buildCritiqueRequest, CRITIQUE_PROMPT } from './critique-prompt.mjs'

async function localPass(description, reply) {
  const result = await generateSite({
    description, model: 'GigaChat-3-Ultra', askGigaChat: async () => reply,
    deadlineMs: 1000, minAttemptMs: 1001, now: () => 0,
  })
  const { attempts, outcome, document } = result
  const prepared = attempts[0]?.document ?? result.recovery?.document
  const diagnostics = [...(attempts[0]?.decodeDiagnostics ?? []), ...(prepared?.diagnostics ?? [])]
  const fixedCodes = prepared?.fixedCodes ?? []
  const dsl = document ? serializeDsl(document) : null
  let usable = outcome === 'valid' && dsl !== null
  if (usable) {
    try {
      const strict = parseDsl(dsl)
      usable = !validateDocument(strict.document).some(({ severity }) => severity === 'error')
    } catch { usable = false }
  }
  return { outcome, usable, dsl, diagnostics, fixedCodes }
}

export async function prepareCritique({ scenario, reply }) {
  const { id, description, facts } = scenario
  const first = await localPass(description, reply)
  const user = buildCritiqueRequest(description, first.usable ? first.dsl : reply.text, first.diagnostics, first.fixedCodes)
  const request = { system: CRITIQUE_PROMPT, user }
  const requestHash = createHash('sha256').update(JSON.stringify(request)).digest('hex')
  return {
    id, description, facts, first: { ...first, raw: reply.text },
    critique: { requestHash, ...request },
  }
}

export async function assessRefinement(prepared, response) {
  if (response.requestHash !== prepared.critique.requestHash) {
    throw new Error(`Ответ ${prepared.id} не соответствует сохранённому запросу`)
  }
  const refined = await localPass(prepared.description, response.reply)
  return {
    ...prepared, refined: { ...refined, raw: response.reply.text },
    // Техническая валидность не даёт права выбирать сайт по смыслу.
    decision: refined.usable ? 'manual-review' : 'technical-rejection',
    retainedDsl: prepared.first.usable || prepared.first.outcome === 'recovered' ? prepared.first.dsl : null,
  }
}

async function main() {
  const [recordings, out, responses] = process.argv.slice(2)
  if (!recordings || !out) throw new Error('Укажите каталог записей, новый каталог результатов и, при наличии, каталог ответов.')
  const files = (await readdir(recordings)).filter((name) => /^initial-\d+-new\.json$/.test(name)).sort()
  if (files.length !== 6) throw new Error('Ожидаются шесть сохранённых первых ответов нового промпта.')
  const results = []
  for (const file of files) {
    const row = JSON.parse(await readFile(join(recordings, file), 'utf8'))
    const prepared = await prepareCritique(row)
    if (responses) {
      const response = JSON.parse(await readFile(join(responses, prepared.id + '.json'), 'utf8'))
      results.push(await assessRefinement(prepared, response))
    } else {
      results.push({ ...prepared, decision: 'awaiting-response', retainedDsl: prepared.first.usable || prepared.first.outcome === 'recovered' ? prepared.first.dsl : null })
    }
  }
  await mkdir(out, { mode: 0o700 })
  for (const result of results) {
    await writeFile(join(out, result.id + '.json'), JSON.stringify(result, null, 2) + '\n', { mode: 0o600 })
    if (result.retainedDsl) await writeFile(join(out, result.id + '-first.md'), result.retainedDsl, { mode: 0o600 })
    if (result.refined?.usable) await writeFile(join(out, result.id + '-refined.md'), result.refined.dsl, { mode: 0o600 })
  }
  console.log(`Подготовлено: ${results.length}. Пригодных первых документов: ${results.filter(({ first }) => first.usable).length}. Сетевых вызовов нет.`)
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) await main()
