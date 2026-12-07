import { generateSite } from '../src/document/generation/generate.ts'
import { serializeDsl } from '../src/document/dsl.ts'
import { askGigaChat } from '../supabase/functions/_shared/gigachat.ts'
import { limitLiveFetch, preflightLive } from './live-guard.mjs'

const [input, out, budget, reservations] = Deno.args
if (input === '--check') {
  await preflightLive({ checkOnly: true })
  console.log('Предпроверка разрешений и парсера пройдена. Сетевых вызовов нет.')
} else {
  if (!input || !out) throw Error('Укажите зафиксированный JSON со сценариями, каталог результатов и предел POST')
  await preflightLive()
  if (!Deno.env.get('GIGACHAT_CA_CERT_B64')) {
    const ca = Deno.readFileSync('certs/russian_trusted_ca_bundle.pem')
    Deno.env.set('GIGACHAT_CA_CERT_B64', btoa(String.fromCharCode(...ca)))
  }
  const scenarios = JSON.parse(Deno.readTextFileSync(input))
  if (!Array.isArray(scenarios) || scenarios.some(({ id, description, facts }) =>
    typeof id !== 'string' || !/^[-\w]+$/.test(id) || typeof description !== 'string' || !Array.isArray(facts)) ||
    new Set(scenarios.map(({ id }) => id)).size !== scenarios.length) throw Error('Неверные сценарии или критерии')
  globalThis.fetch = limitLiveFetch({ directory: reservations ?? out + '/reservations', limit: Number(budget) })
  for (const scenario of scenarios) {
    const target = out + '/' + scenario.id + '.json'
    if (exists(target)) continue
    const result = await generateSite({
      description: scenario.description, model: 'GigaChat-3-Ultra', deadlineMs: 120_000,
      requestTimeoutMs: 55_000, minAttemptMs: 1000, askGigaChat,
    })
    Deno.writeTextFileSync(target, JSON.stringify({
      scenario, ...result, dsl: result.document ? serializeDsl(result.document) : null,
    }, null, 2) + '\n', { mode: 0o600 })
  }
}

function exists(file) {
  try { return Deno.statSync(file).isFile } catch (error) {
    if (error instanceof Deno.errors.NotFound) return false
    throw error
  }
}
