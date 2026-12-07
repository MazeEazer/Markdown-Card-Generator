import { createHash } from 'node:crypto'
import { askGigaChat } from '../supabase/functions/_shared/gigachat.ts'
import { limitLiveFetch, preflightLive } from './live-guard.mjs'
import { CRITIQUE_PROMPT } from './critique-prompt.mjs'

const [input, out] = Deno.args
if (!input || !out) throw Error('Укажите подготовленные запросы и новый каталог')
await preflightLive()
const jobs = []
for (const id of ['01', '02', '03', '04', '05', '06']) {
  const { critique } = JSON.parse(Deno.readTextFileSync(input + '/' + id + '.json'))
  const { system, user, requestHash } = critique
  if (system !== CRITIQUE_PROMPT ||
      createHash('sha256').update(JSON.stringify({ system, user })).digest('hex') !== requestHash) {
    throw Error('Подготовленный запрос изменился: ' + id)
  }
  jobs.push({ id, system, user, requestHash })
}
if (!Deno.env.get('GIGACHAT_CA_CERT_B64')) {
  const ca = Deno.readFileSync('certs/russian_trusted_ca_bundle.pem')
  Deno.env.set('GIGACHAT_CA_CERT_B64', btoa(String.fromCharCode(...ca)))
}
await Deno.mkdir(out, { mode: 0o700 })
const write = (name, data) => Deno.writeTextFileSync(out + '/' + name, JSON.stringify(data, null, 2) + '\n', { mode: 0o600 })
const native = globalThis.fetch
const sent = new Set()
let id = ''
let oauth = 0
const network = limitLiveFetch({ directory: out + '/reservations', limit: 6, fetchProvider: async (input, init) => {
  const url = new URL(input instanceof Request ? input.url : input)
  if (url.pathname === '/api/v2/oauth') { oauth++; return native(input, init) }
  sent.add(id)
  const record = { id, request: JSON.parse(init.body) }
  write('http-' + id + '.json', record)
  const started = performance.now()
  try {
    const response = await native(input, init)
    const raw = await response.clone().text()
    write('http-' + id + '.json', { ...record, status: response.status, raw, latencyMs: performance.now() - started })
    return response
  } catch (error) {
    write('http-' + id + '.json', { ...record, error: String(error), latencyMs: performance.now() - started })
    throw error
  }
} })
globalThis.fetch = (input, init) => {
  const url = new URL(input instanceof Request ? input.url : input)
  if (url.pathname === '/v1/chat/completions' && sent.has(id)) throw Error('Транспортный повтор сценария отключён')
  return network(input, init)
}
for (const job of jobs) {
  id = job.id
  const started = performance.now()
  let reply
  let error
  try {
    reply = await askGigaChat('GigaChat-3-Ultra', job.system, job.user, 55_000)
  } catch (failure) {
    error = String(failure)
    reply = { text: '' }
  }
  write(id + '.json', { requestHash: job.requestHash, reply, error, latencyMs: performance.now() - started })
  write('budget.json', { post: sent.size, oauth })
  console.log(id, reply.finishReason ?? error, reply.tokensIn, reply.tokensOut)
}
