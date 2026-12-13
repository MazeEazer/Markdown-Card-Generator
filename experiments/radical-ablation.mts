// @ts-nocheck
// Сравнивает текущий генератор (B) с исходным коммитом (A) на записанных ответах.
// Offline: node experiments/radical-ablation.mts BASELINE RESULTS OUT
// Live:    npx deno@2.9.6 run --config supabase/functions/generate-site/deno.json \
//            --env-file=../MD-Card-3-Demo/.env.tatnet.local \
//            experiments/radical-ablation.mts BASELINE RESULTS OUT live 30
// В live-режиме записанные ответы берутся без запроса, отсутствующие — запрашиваются у GigaChat
// и складываются в кэш. Повторный запуск продолжает с места остановки.
import { createHash } from 'node:crypto'
import { mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { serializeDsl } from '../src/document/dsl.ts'

const [baseline, root = '../MD-Card-3-Demo/experiments/results',
  out = 'experiments/results/radical-ablation', mode = 'offline', limit = '0', casesPath] = process.argv.slice(2)
if (!baseline) throw new Error('Укажите каталог со снимком src исходного коммита')
const live = mode === 'live'
if (live && typeof Deno === 'undefined') throw new Error('Live-режим запускается через Deno')
const maxCalls = Number(limit)
if (live && !(maxCalls > 0)) throw new Error('Для live-режима укажите предел запросов')

const previous = await import(pathToFileURL(resolve(baseline, 'src/document/generation/generate.ts')).href)
const current = await import('../src/document/generation/generate.ts')
const provider = live ? (await import('../supabase/functions/_shared/gigachat.ts')).askGigaChat : null
if (live && !Deno.env.get('GIGACHAT_CA_CERT_B64')) {
  const ca = readFileSync('certs/russian_trusted_ca_bundle.pem')
  Deno.env.set('GIGACHAT_CA_CERT_B64', btoa(String.fromCharCode(...ca)))
}

const RUNS = ['ffab83b-markdown-pilot', 'ffab83b-markdown-pilot-v2', 'md-card-3-release']

// Числа цен, часов и условий. Телефоны, почта и ссылки исключены, чтобы формат не давал различий.
const stripContacts = (text) => text
  .replace(/https?:\/\/\S+/gi, ' ')
  .replace(/[\w.+-]+@[\w.-]+\.\w+/gi, ' ')
  .replace(/\+?\d[\d\s().-]{6,}\d/g, (run) => run.replace(/\D/g, '').length >= 10 ? ' ' : run)

function numbers(text) {
  const found = new Set()
  for (const m of stripContacts(text).matchAll(/\d{1,3}(?:[  ]\d{3})+(?!\d)/g)) found.add(m[0].replace(/\D/g, ''))
  for (const m of stripContacts(text).matchAll(/\d+(?:[.,]\d+)?/g)) found.add(m[0].replace(',', '.'))
  return found
}

function contactLiterals(text) {
  const found = []
  for (const m of text.matchAll(/https?:\/\/[^\s)\]>"'«»,;]+|[\w.+-]+@[\w.-]+\.\w+|(?<![\w/])@[a-z\d_][\w.]+|\+?\d[\d ().-]{6,}\d/gi)) {
    const value = m[0].replace(/[.!?]+$/, '')
    found.push(/^\+?\d/.test(value) ? value.replace(/\D/g, '') : value.toLowerCase())
  }
  return found
}

const ungroundedContacts = (description, document) => {
  const known = new Set(contactLiterals(description))
  return contactLiterals(JSON.stringify(document)).filter((value) => !known.has(value))
}

function history(description, dsl, document) {
  if (!document) return { dsl, sections: [], grounded: 0, ungrounded: 0, recall: null, missing: [], contacts: [] }
  const source = new Set(numbers(description))
  const written = numbers(dsl)
  const grounded = [...written].filter((value) => source.has(value))
  return {
    dsl,
    sections: document.sections.map(({ type }) => type),
    grounded: grounded.length,
    ungrounded: written.size - grounded.length,
    recall: source.size ? Math.round((grounded.length / source.size) * 100) / 100 : null,
    missing: [...source].filter((value) => !written.has(value)).slice(0, 12),
    contacts: ungroundedContacts(description, document),
  }
}

function phase(request) {
  if (request.includes('Исправь только перечисленные блоки')) return 'block'
  return request.includes('Твой ответ:') ? 'retry' : 'first'
}

const digest = (text) => createHash('sha256').update(text).digest('hex').slice(0, 24)
const cachePath = join(out, 'live-cache.json')
const cache = new Map()
try {
  for (const [key, value] of Object.entries(JSON.parse(readFileSync(cachePath, 'utf8')))) cache.set(key, value)
} catch (error) {
  if (error.code !== 'ENOENT') throw error
}
function saveCache() {
  writeFileSync(cachePath, JSON.stringify(Object.fromEntries(cache), null, 2) + '\n', { mode: 0o600 })
}

const budget = { live: 0, replayed: 0, cached: 0, missing: 0 }
const traceDir = process.env.RADICAL_TRACE ? join(out, 'trace') : null

async function replay(mod, description, recorded, requestModel, label) {
  const calls = { first: 0, block: 0, retry: 0, missing: 0 }
  const used = new Set()
  const sources = []
  const result = await mod.generateSite({
    model: requestModel, description, deadlineMs: 180_000, requestTimeoutMs: 120_000, minAttemptMs: 20_000,
    askGigaChat: async (model, system, request, timeoutMs) => {
      const kind = phase(request)
      calls[kind]++
      const key = digest(`${system}\n${model}\n${request}`)
      let source
      let reply
      // 1. Точный запрос из архива отдаём без обращения к модели; каждый ответ используется один раз.
      if (!used.has(request) && recorded.has(request)) {
        used.add(request)
        budget.replayed++
        source = 'recorded'
        reply = recorded.get(request)
      // 2. Ранее записанный живой ответ берём из кэша — запуск можно продолжать после остановки.
      } else if (cache.has(key)) {
        budget.cached++
        source = 'cache'
        reply = cache.get(key)
      } else if (!live) {
        calls.missing++
        budget.missing++
        sources.push('missing')
        throw new mod.ModelNotReachedError('Ответ на этот этап не записан', 'unavailable')
      } else if (budget.live >= maxCalls) {
        calls.missing++
        sources.push('budget')
        throw new mod.ModelNotReachedError('Предел запросов эксперимента исчерпан', 'unavailable')
      } else {
        budget.live++
        source = 'live'
        reply = await provider(model, system, request, timeoutMs)
        cache.set(key, reply)
        saveCache()
      }
      sources.push(source)
      // След сравнения для разбора расхождений: запрос, ответ и источник каждого этапа.
      if (traceDir) {
        writeFileSync(join(traceDir, `${label}-${digest(description)}-${key}.json`),
          JSON.stringify({ label, description, kind, source, model, request, reply }, null, 2))
      }
      return reply
    },
  })
  const first = result.attempts[0]
  const dsl = result.document ? serializeDsl(result.document) : ''
  return {
    outcome: result.outcome, failureReason: result.failureReason ?? null, calls, sources,
    first: {
      accepted: Boolean(first?.document),
      codes: first?.document
        ? first.document.fixedCodes ?? []
        : first?.decodeDiagnostics?.map(({ code }) => code) ?? [],
    },
    ...history(description, dsl, result.document),
  }
}

// 1. Основная выборка читается из архива: записанные ответы привязаны к точному тексту запроса.
// 2. Контрольная выборка читается из JSON: первый ответ A получает живым, B берёт его из общего
//    кэша по тому же запросу, поэтому оба варианта видят одинаковый исходный ответ.
const cases = []
if (casesPath) {
  for (const item of JSON.parse(readFileSync(casesPath, 'utf8'))) {
    cases.push({
      run: 'control', id: item.id, title: item.title, description: item.description,
      privateMarkers: item.privateMarkers ?? [], expectedTypes: item.expectedTypes ?? [],
      model: 'GigaChat-3-Ultra', recorded: new Map(), original: null,
    })
  }
} else {
  for (const run of RUNS) {
    const folder = join(root, run, 'records')
    const recorded = new Map()
    for (const file of readdirSync(folder).filter((name) => name.endsWith('.json')).sort()) {
      const record = JSON.parse(readFileSync(join(folder, file), 'utf8'))
      for (const row of record.journal.rows) {
        if (row.stage !== 'model' || !row.output || recorded.has(row.request)) continue
        recorded.set(row.request, {
          text: row.output, finishReason: row.finish_reason ?? undefined,
          tokensIn: row.tokens_in ?? undefined, tokensOut: row.tokens_out ?? undefined,
          tokensPrecached: row.precached_prompt_tokens ?? undefined, responseModel: row.response_model ?? undefined,
        })
      }
      cases.push({
        run, id: record.id, title: record.case.title,
        description: record.case.description,
        privateMarkers: record.case.privateMarkers ?? [],
        expectedTypes: record.case.expectedTypes ?? [],
        model: record.model, recorded,
        original: { outcome: record.outcome, calls: record.journal.rows.length },
      })
    }
  }
}

mkdirSync(out, { recursive: true })
if (traceDir) mkdirSync(traceDir, { recursive: true })
const rows = []
for (const item of cases) {
  const { run, id, title, description, privateMarkers, expectedTypes, recorded, model, original } = item
  const before = await replay(previous, description, recorded, model, 'a')
  const after = await replay(current, description, recorded, model, 'b')
  const markers = privateMarkers.filter((marker) =>
    `${before.dsl}\n${after.dsl}`.toLowerCase().includes(marker.toLowerCase()))
  const row = {
    run, id, title, expectedTypes, original, markers,
    a: { ...before, missingTypes: expectedTypes.filter((type) => !before.sections.includes(type)) },
    b: { ...after, missingTypes: expectedTypes.filter((type) => !after.sections.includes(type)) },
  }
  rows.push(row)
  console.log(JSON.stringify({
    id: `${run}/${id}`, a: row.a.outcome, b: row.b.outcome,
    aCalls: before.calls, bCalls: after.calls, aSources: before.sources, bSources: after.sources,
    aFirst: before.first, bFirst: after.first,
    aGrounded: before.grounded, aUngrounded: before.ungrounded, bGrounded: after.grounded, bUngrounded: after.ungrounded,
    markers,
  }))
}
writeFileSync(join(out, 'ablation.json'), JSON.stringify(rows, null, 2) + '\n')
writeFileSync(join(out, 'budget.json'), JSON.stringify({ mode, maxCalls, ...budget }, null, 2) + '\n')
console.log(`\nЗаписано ${rows.length} сценариев в ${out}/ablation.json`)
console.log(`Запросы: live ${budget.live}, записанных ${budget.replayed}, из кэша ${budget.cached}, без ответа ${budget.missing}`)
