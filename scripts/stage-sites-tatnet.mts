// Run only inside the approved TatNet environment. Site content stays in memory and in the target database.
import { randomUUID } from 'node:crypto'
import { convertSiteRow } from './legacy/siteRow.ts'

const rawUrl = process.env.MDCARD_MIGRATION_SUPABASE_URL
const serviceKey = process.env.MDCARD_MIGRATION_SERVICE_ROLE_KEY
const expectedHost = process.env.MDCARD_MIGRATION_EXPECTED_HOST
if (!rawUrl || !serviceKey || !expectedHost) throw new Error('Задайте URL, ожидаемый хост и ключ миграции')
const target = new URL(rawUrl)
if (target.protocol !== 'https:' || target.host !== expectedHost || !target.hostname.endsWith('.supa.tatnet.cloud') ||
    target.port || target.username || target.password || target.pathname !== '/' || target.search || target.hash) {
  throw new Error('URL не соответствует ожидаемой базе Supabase TatNet')
}

const headers = {
  apikey: serviceKey,
  Authorization: 'Bearer ' + serviceKey,
  'Content-Type': 'application/json',
  Prefer: 'return=minimal',
}

async function request(path: string, method: 'GET' | 'POST', payload?: unknown) {
  const response = await fetch(new URL(path, target), {
    method,
    headers,
    body: payload === undefined ? undefined : JSON.stringify(payload),
    redirect: 'error',
    signal: AbortSignal.timeout(30_000),
  }).catch(() => { throw new Error('Supabase: ошибка соединения или таймаут') })
  if (!response.ok) throw new Error(`Supabase: ${method} ${path.split('?')[0]} → HTTP ${response.status}`)
  return response
}

const runId = randomUUID()
let cursor = ''
let count = 0

try {
  for (;;) {
    const query = new URLSearchParams({ select: 'id,markdown', order: 'id.asc', limit: '50' })
    if (cursor) query.set('id', `gt.${cursor}`)
    const response = await request(`/rest/v1/sites?${query}`, 'GET')
    const rows: unknown = await response.json().catch(() => { throw new Error('Supabase: ответ не является JSON') })
    if (!Array.isArray(rows)) throw new Error('Ожидался массив сайтов')
    if (!rows.length) break

    const batch = rows.map((row, i) => {
      try {
        return { run_id: runId, ...convertSiteRow(row) }
      } catch {
        throw new Error(`Ошибка преобразования строки ${count + i + 1}; проверьте исходную запись внутри TatNet`)
      }
    })
    const lastId = batch[batch.length - 1].id
    if (lastId <= cursor) throw new Error('Пагинация не продвигается')
    await request('/rest/v1/mdcard_migration_sites', 'POST', batch)
    cursor = lastId
    count += batch.length
  }

  await request('/rest/v1/mdcard_migration_runs', 'POST', { run_id: runId, site_count: count })
  console.log(`Run ID: ${runId}; документов: ${count}`)
} catch (error) {
  // Do not log response bodies, source text, or identifiers of individual sites.
  const message = error instanceof Error ? error.message : 'Неизвестная ошибка'
  console.error(`Сеанс ${runId} не завершён. ${message}`)
  process.exitCode = 1
}
