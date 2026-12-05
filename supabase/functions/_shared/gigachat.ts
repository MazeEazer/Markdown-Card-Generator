// GIGACHAT_AUTH_KEY и GIGACHAT_CA_CERT_B64 задаются только на сервере.
import { GENERATION_PARAMS, ModelNotReachedError, type ChatModel } from '../../../src/document/generation/generate.ts'

const OAUTH_URL = 'https://ngw.devices.sberbank.ru:9443/api/v2/oauth'
const CHAT_URL = 'https://api.giga.chat/v1/chat/completions'
const BUSY_DELAYS = [2000, 4000]

export const GIGACHAT_PARAMS = {
  temperature: GENERATION_PARAMS.temperature,
  max_tokens: GENERATION_PARAMS.maxTokens,
}

let token: { value: string; expiresAt: number } | undefined
let client: Deno.HttpClient | undefined

function request(url: string, init: RequestInit): Promise<Response> {
  const encoded = Deno.env.get('GIGACHAT_CA_CERT_B64')
  if (encoded && !client) {
    const caCerts = atob(encoded).split(/(?<=-----END CERTIFICATE-----)/)
      .map((certificate) => certificate.trim())
      .filter((certificate) => certificate.startsWith('-----BEGIN CERTIFICATE-----'))
    if (!caCerts.length) throw new Error('В GIGACHAT_CA_CERT_B64 не найдено ни одного сертификата')
    client = Deno.createHttpClient({ caCerts })
  }
  return fetch(url, { ...init, client })
}

async function getToken(signal: AbortSignal): Promise<string> {
  if (token && Date.now() < token.expiresAt - 60_000) return token.value
  const key = Deno.env.get('GIGACHAT_AUTH_KEY')
  if (!key) throw new ModelNotReachedError('Секрет GIGACHAT_AUTH_KEY не задан', 'unavailable')

  let response: Response
  try {
    response = await request(OAUTH_URL, {
      method: 'POST',
      headers: {
        Authorization: `Basic ${key}`,
        RqUID: crypto.randomUUID(),
        'Content-Type': 'application/x-www-form-urlencoded',
        Accept: 'application/json',
      },
      body: `scope=${Deno.env.get('GIGACHAT_SCOPE') ?? 'GIGACHAT_API_PERS'}`,
      signal,
    })
  } catch (error) {
    throw new ModelNotReachedError(`OAuth: ${error instanceof Error ? error.message : String(error)}`, 'unavailable')
  }
  if (!response.ok) {
    const body = (await response.text()).slice(0, 300)
    throw new ModelNotReachedError(`OAuth ${response.status}: ${body}`, response.status === 429 ? 'busy' : 'unavailable')
  }
  const data = await response.json()
  token = { value: data.access_token, expiresAt: data.expires_at }
  return token.value
}

async function complete(model: string, system: string, user: string, timeoutMs: number) {
  const signal = AbortSignal.timeout(timeoutMs)
  const accessToken = await getToken(signal)
  let response: Response
  try {
    response = await request(CHAT_URL, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${accessToken}`,
        'Content-Type': 'application/json',
        Accept: 'application/json',
        'User-Agent': 'md-card',
      },
      body: JSON.stringify({
        model,
        messages: [{ role: 'system', content: system }, { role: 'user', content: user }],
        ...GIGACHAT_PARAMS,
      }),
      signal,
    })
  } catch (error) {
    if (signal.aborted) throw new Error('Chat: время ожидания ответа истекло')
    throw new ModelNotReachedError(`Chat: ${error instanceof Error ? error.message : String(error)}`, 'unavailable')
  }

  if (!response.ok) {
    const body = (await response.text().catch(() => '')).slice(0, 300)
    const message = `Chat ${response.status}: ${body}`
    if (response.status === 429) throw new ModelNotReachedError(message, 'busy')
    if (response.status === 401) {
      token = undefined
      throw new ModelNotReachedError(message, 'unavailable')
    }
    throw new Error(message)
  }

  try {
    const data = await response.json()
    const choice = data.choices?.[0]
    return {
      text: choice?.message?.content ?? '',
      finishReason: choice?.finish_reason,
      tokensIn: data.usage?.prompt_tokens,
      tokensOut: data.usage?.completion_tokens,
      tokensPrecached: data.usage?.precached_prompt_tokens,
      responseModel: data.model,
    }
  } catch (error) {
    if (signal.aborted) throw new Error('Chat: время ожидания ответа истекло')
    throw new Error(`Chat: ответ не разобран — ${error instanceof Error ? error.message : String(error)}`)
  }
}

export const askGigaChat: ChatModel = async (model, system, request, timeoutMs) => {
  const deadline = Date.now() + timeoutMs
  for (let retry = 0; ; retry++) {
    try {
      return await complete(model, system, request, Math.max(1, deadline - Date.now()))
    } catch (error) {
      const delay = BUSY_DELAYS[retry]
      if (!(error instanceof ModelNotReachedError) || error.reason !== 'busy') throw error
      if (delay === undefined || Date.now() + delay >= deadline) throw error
      // Ответ 429 означает, что GigaChat ещё не принял запрос.
      await new Promise((resolve) => setTimeout(resolve, delay))
    }
  }
}
