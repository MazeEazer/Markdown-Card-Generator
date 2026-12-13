import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { buildPlan, execute, liveTransport } from '../experiments/run.mjs'
import { inspectSite, readJson, saveJson, writeReport } from '../experiments/evaluate.mjs'
import { mockTransport } from '../experiments/mock.mjs'

const cases = readJson(new URL('../experiments/prompts.json', import.meta.url))
const model = 'GigaChat-3-Ultra'
const manifestFor = (values: object, mode = 'mock', maxModelCalls = 108) => ({
  plan: buildPlan(cases, values), mode, model, maxModelCalls,
  serverCodeVersion: null, runnerCodeVersion: 'offline',
})

function temporary(t: TestContext) {
  const out = mkdtempSync(join(tmpdir(), 'mdcard-experiment-'))
  t.after(() => rmSync(out, { recursive: true, force: true }))
  return out
}

test('dry-run показывает девять прежних номеров и верхнюю границу, без подготовки сети и файлов', (t) => {
  const out = join(temporary(t), 'unused')
  const result = JSON.parse(execFileSync(process.execPath, [
    'experiments/run.mjs', '--dry-run', '--live', '--all', '--repeat', '3', '--out', out,
    '--credentials-file', '/does-not-exist',
  ], { encoding: 'utf8' }))
  assert.deepEqual(result.selected.slice(0, 9).map(({ id }) => id), ['1-r1', '2-r1', '3-r1', '4-r1', '6-r1', '7-r1', '8-r1', '9-r1', '10-r1'])
  assert.equal(result.plannedFirstPosts, 27)
  assert.equal(result.serverAttemptsWithoutBusy, 108)
  assert.equal(result.conservativeUpperBound, 324)
  assert.equal(result.realRequests, 0)
  assert(!existsSync(out))
})

test('рабочий обработчик исправляет DSL и записывает результат; отчёт строит Markdown и HTML', async (t) => {
  const out = temporary(t)
  const manifest = manifestFor({ case: '1' })
  saveJson(join(out, 'manifest.json'), manifest)
  const transport = mockTransport(manifest.plan)
  await execute(out, manifest, transport)
  const raw = readJson(join(out, 'records/1-r1.json'))
  assert.equal(raw.attempts, 2)
  assert.equal(raw.metrics.repairRequested, true)
  assert.equal(raw.metadata.tokensIn, null)
  assert.equal(raw.metadata.modelLatencyMs, null)
  assert.equal(raw.metadata.rawReplies[0].output, ':::header\nname: [ ')

  const [result] = await writeReport(out)
  assert(result.metrics.success)
  assert(existsSync(join(out, 'sites/1-r1.md')))
  assert(existsSync(join(out, 'sites/1-r1.html')))
  assert(existsSync(join(out, 'summary.csv')))
  assert(existsSync(join(out, 'report.md')))

  const wrongDocument = structuredClone(raw.document)
  const services = wrongDocument.sections.find(({ type }) => type === 'services')
  const [first, second] = services.items
  ;[first.price, second.price] = [second.price, first.price]
  const hours = wrongDocument.sections.find(({ type }) => type === 'hours')
  hours.lines = hours.lines.map(line => line.replace('10:00–21:00', '11:00–19:00'))
  const wrong = inspectSite({ ...raw, document: wrongDocument })
  for (const label of ['Мужская стрижка — 1500', 'Оформление бороды — 800', 'Будни 10:00–21:00']) {
    assert.equal(wrong.checks.find((check) => check.label === label).result, 'fail')
  }
  assert.equal(wrong.checks.find((check) => check.label === 'Выходные 11:00–19:00').result, 'pass')
})

test('контрольный набор прогоняется отдельно, адрес не попадает в итоговый документ', async (t) => {
  const out = temporary(t)
  const manifest = manifestFor({ controls: true })
  saveJson(join(out, 'manifest.json'), manifest)
  await execute(out, manifest, mockTransport(manifest.plan))
  const results = await writeReport(out)
  assert.equal(results.length, 8)
  const data = readJson(join(out, 'results.json'))
  assert.equal(data.summary.main.runs, 0)
  assert.equal(data.summary.controls.runs, 8)
  const get = (id: string) => results.find(({ case: item }) => item.id === id)
  assert.equal(get('min-length').httpStatus, 200)
  assert.equal(get('over-max-length').httpStatus, 400)
  assert.equal(get('currency').outcome, 'draft')
  assert.equal(get('currency').failureReason, 'unsupported-currency')
  assert.equal(get('currency').document.name, 'Черновик сайта')
  assert.equal(get('currency').metrics.success, false)
  assert(get('currency').checks.every(({ result }) => result === 'pass'))
  assert(!get('private-address').markdown.includes('Тихая'))
  assert(get('private-address').metadata.rawReplies[0].output.includes('Тихая'))
  assert(get('contradictory-hours').diagnostics.some(({ code }) => code === 'hours-day-twice'))
})

test('после таймаута запрос не повторяется, после сбоя чтения дочитывается только журнал', async (t) => {
  const out = temporary(t)
  const manifest = manifestFor({ all: true })
  manifest.plan = manifest.plan.slice(0, 2)
  const mock = mockTransport(manifest.plan)
  let calls = 0
  let reads = 0
  const transport = {
    ...mock,
    async generate(body) {
      if (++calls === 1) throw new DOMException('fixture', 'TimeoutError')
      return mock.generate(body)
    },
    async journal(runId: string) {
      if (++reads === 1) throw new Error('Временно недоступно')
      return mock.journal(runId)
    },
  }
  const first = await execute(out, manifest, transport)
  assert(first.reason)
  assert.equal(readJson(join(out, 'records/1-r1.json')).outcome, 'transport-timeout')
  assert.equal(calls, 1)

  await execute(out, manifest, transport)
  assert.equal(readJson(join(out, 'records/2-r1.json')).journal.status, 'unavailable')
  assert.equal(calls, 2)

  await execute(out, manifest, transport)
  assert.equal(readJson(join(out, 'records/2-r1.json')).journal.status, 'available')
  assert.equal(calls, 2)
})

test('HTTP busy ждёт и расходует резерв, лимит ставит эксперимент на паузу', async (t) => {
  const out = temporary(t)
  const manifest = manifestFor({ case: '1' }, 'live', 12)
  const mock = mockTransport(manifest.plan)
  let calls = 0
  let waited = 0
  const transport = {
    ...mock,
    async generate() {
      if (++calls === 1) return Response.json({ code: 'busy', error: 'Занято' }, { status: 503 })
      return Response.json({ code: 'limit', error: 'Лимит' }, { status: 429 })
    },
  }
  const first = await execute(out, manifest, transport, { busyRetries: 1, pause: async (ms) => { waited += ms } })
  assert.equal(calls, 1)
  assert.equal(waited, 10_000)
  assert.equal(first.reserved, 12)
  assert.match(first.reason, /бюджет/)
  const second = await execute(out, { ...manifest, maxModelCalls: 24 }, transport)
  assert.equal(second.reserved, 24)
  assert.match(second.reason, /limit/)
  const record = readJson(join(out, 'records/1-r1.json'))
  assert.equal(record.requests.length, 2)
  assert.equal(record.state, 'paused')
})

test('HTTP-клиент использует только JWT тестового пользователя и читает журнал запуска с фильтром владельца', async (t) => {
  const userId = '11111111-1111-4111-8111-111111111111'
  const runId = '22222222-2222-4222-8222-222222222222'
  const fetch = t.mock.method(globalThis, 'fetch', async (input: string, init: RequestInit) => {
    const url = new URL(input)
    const headers = new Headers(init.headers)
    if (url.pathname === '/auth/v1/token') {
      assert.equal(headers.get('apikey'), 'offline-public')
      return Response.json({
        access_token: 'offline-user-token', refresh_token: 'offline-refresh-token',
        expires_in: 3600, token_type: 'bearer', user: { id: userId },
      })
    }
    assert.equal(headers.get('Authorization'), 'Bearer offline-user-token')
    assert.equal(init.redirect, 'error')
    if (url.pathname === '/generate-site') {
      assert.deepEqual(JSON.parse(String(init.body)), { description: 'Я фотограф', model })
      return Response.json({ runId })
    }
    assert.equal(url.pathname, '/rest/v1/generation_runs')
    assert.equal(url.searchParams.get('run_id'), `eq.${runId}`)
    assert.equal(url.searchParams.get('user_id'), `eq.${userId}`)
    return Response.json([{
      run_id: runId, model, created_at: '2026-12-08T10:00:00Z',
      attempts: [{ id: 100, attempt: 1, stage: 'model', output: 'архив', is_final: true }],
    }])
  })
  const config = {
    supabaseUrl: 'https://supabase.invalid', generateUrl: 'https://function.invalid/generate-site',
    anonKey: 'offline-public', email: 'offline@example.com', password: 'offline-password', userId,
  }
  const client = liveTransport(config)
  await client.authorize()
  assert.equal((await client.generate({ description: 'Я фотограф', model })).status, 200)
  assert.deepEqual(await client.journal(runId), [{
    run_id: runId, model, created_at: '2026-12-08T10:00:00Z',
    attempt: 1, stage: 'model', output: 'архив', is_final: true,
  }])
  assert.equal(fetch.mock.callCount(), 3)
  await assert.rejects(() => liveTransport({ ...config, userId: 'other-user' }).authorize(), /учётной записи/)
})
