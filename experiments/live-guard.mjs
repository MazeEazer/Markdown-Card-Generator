import { parseDsl } from '../src/document/dsl.ts'
import { DSL_EXAMPLE } from '../src/document/generation/prompt.ts'

const oauth = 'https://ngw.devices.sberbank.ru:9443/api/v2/oauth'
const completion = 'https://api.giga.chat/v1/chat/completions'
const variables = ['LOG_TOKENS', 'LOG_STREAM', 'GIGACHAT_AUTH_KEY', 'GIGACHAT_SCOPE', 'GIGACHAT_CA_CERT_B64']

export async function preflightLive({ checkOnly = false } = {}) {
  const permissions = variables.map((variable) => ({ name: 'env', variable }))
  if (!checkOnly) {
    permissions.push(...[oauth, completion].map((url) => {
      const { hostname, port } = new URL(url)
      return { name: 'net', host: hostname + ':' + (port || '443') }
    }))
  }
  for (const permission of permissions) {
    if ((await Deno.permissions.query(permission)).state !== 'granted') {
      throw new Error('Предпроверка: не разрешено ' + (permission.variable ?? permission.host))
    }
  }
  // Нужен фактический разбор через YAML и Markdown в том же Deno до первого POST.
  if (parseDsl(DSL_EXAMPLE).document.sections.length !== 11) throw new Error('Предпроверка: неполный контрольный документ')
  if (!checkOnly && !Deno.env.get('GIGACHAT_AUTH_KEY')) throw new Error('Предпроверка: ключ OAuth не задан')
}

export function limitLiveFetch({ directory, limit, fetchProvider = globalThis.fetch }) {
  if (!Number.isInteger(limit) || limit < 1 || limit > 40) throw new Error('Лимит должен быть от 1 до 40')
  Deno.mkdirSync(directory, { recursive: true, mode: 0o700 })
  return async (input, init) => {
    const url = new URL(input instanceof Request ? input.url : input).href
    const method = init?.method ?? (input instanceof Request ? input.method : 'GET')
    if (method !== 'POST' || (url !== completion && url !== oauth)) throw new Error('Запрещён внешний маршрут')
    if (url === completion) {
      let reserved = false
      for (let index = 1; index <= limit; index++) {
        try {
          const slot = Deno.openSync(`${directory}/post-${index}`, { write: true, createNew: true, mode: 0o600 })
          try { slot.writeSync(new TextEncoder().encode(new Date().toISOString())) } finally { slot.close() }
          reserved = true
          break
        } catch (error) {
          if (!(error instanceof Deno.errors.AlreadyExists)) throw error
        }
      }
      if (!reserved) throw new Error('Достигнут жёсткий предел POST к модели')
    }
    return await fetchProvider(input, { ...init, redirect: 'error' })
  }
}
