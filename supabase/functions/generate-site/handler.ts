// Логика функции generate-site без Supabase и GigaChat: зависимости передаются снаружи (index.ts),
// поэтому HTTP-сценарий проверяется без сети.
// Вход: POST { description, business?, model?, siteId? } с JWT пользователя.
// Выход: { runId, outcome, markdown, message, attempts } или { error, code? }.

import {
  type ChatModel,
  DEFAULT_MODEL,
  DESCRIPTION_LIMITS,
  GENERATION_MODELS,
  type GenerationModel,
  generateSite,
  outcomeMessage,
} from '../../../src/dsl/generation/generate.ts'
import { logRows, type GenerationLogRow } from '../../../src/dsl/generation/journal.ts'
import { buildSystemPrompt } from '../../../src/dsl/generation/prompt.ts'
import { BUSINESS_NAMES, type BusinessName } from '../../../src/dsl/schema/frontmatter.ts'

/** Бюджет самой генерации. JWT, подсчёт лимита и запись журнала занимают дополнительное время. */
export const DEADLINE_MS = 120_000
/** Предел одного запроса к GigaChat; фактический — не больше времени до дедлайна. */
export const REQUEST_TIMEOUT_MS = 90_000
/** Новую попытку не начинаем, если до дедлайна меньше: ответ не успеет, а токены потратятся. */
export const MIN_ATTEMPT_MS = 20_000
export const DEFAULT_DAILY_LIMIT = 20
const DAY_MS = 24 * 60 * 60 * 1000

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

export interface GenerateServices {
  /** id пользователя по заголовку Authorization или null, если сессия недействительна */
  getUserId(authHeader: string): Promise<string | null>
  /** Сайт принадлежит пользователю — проверка с его JWT */
  siteBelongsToUser(authHeader: string, siteId: string, userId: string): Promise<boolean>
  /** Сколько запусков generate с обращением к модели у пользователя с момента since */
  countRuns(userId: string, since: Date): Promise<number>
  insertLogs(rows: GenerationLogRow[]): Promise<void>
  askGigaChat: ChatModel
  /** То, что реально уходит в нейросеть при каждом вызове, — для колонки params */
  params: Record<string, unknown>
  dailyLimit: number
  unlimitedUsers: ReadonlySet<string>
}

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
}

function json(body: unknown, status = 200): Response {
  return Response.json(body, { status, headers: corsHeaders })
}

/** Ошибка, текст которой можно показать пользователю. code — для фронтенда: busy — повторить, limit — нет. */
class PublicError extends Error {
  readonly status: number
  readonly code?: 'limit'
  constructor(message: string, status = 400, code?: 'limit') {
    super(message)
    this.status = status
    this.code = code
  }
}

interface Input {
  description: string
  business?: BusinessName
  model: GenerationModel
  siteId?: string
}

function parseInput(body: unknown): Input {
  if (!body || typeof body !== 'object') throw new PublicError('Не получилось прочитать запрос')
  const description = 'description' in body ? body.description : undefined
  const requestedBusiness = 'business' in body ? body.business : undefined
  const requestedModel = 'model' in body ? body.model : DEFAULT_MODEL
  const mode = 'mode' in body ? body.mode : undefined
  const siteId = 'siteId' in body ? body.siteId : undefined

  if (typeof description !== 'string' || description.trim().length < DESCRIPTION_LIMITS.min) {
    throw new PublicError('Опишите бизнес хотя бы одним-двумя предложениями: чем занимаетесь, где, как с вами связаться')
  }
  if (description.length > DESCRIPTION_LIMITS.max) {
    throw new PublicError(`Описание слишком длинное — сократите его до ${DESCRIPTION_LIMITS.max} символов`)
  }
  const business = BUSINESS_NAMES.find((name) => name === requestedBusiness)
  if (requestedBusiness !== undefined && !business) throw new PublicError('Неизвестный вид бизнеса')
  if (mode !== undefined && mode !== 'json') throw new PublicError('Поддерживается только генерация через JSON')
  const model = GENERATION_MODELS.find((name) => name === requestedModel)
  if (!model) throw new PublicError('Неизвестная модель')
  if (siteId !== undefined && (typeof siteId !== 'string' || !UUID.test(siteId))) throw new PublicError('Неверный идентификатор сайта')

  return {
    description: description.trim(),
    business,
    model,
    siteId,
  }
}

async function promptVersion(prompt: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(prompt))
  return Array.from(new Uint8Array(digest, 0, 6), (byte) => byte.toString(16).padStart(2, '0')).join('')
}

export async function handleGenerate(req: Request, services: GenerateServices): Promise<Response> {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: corsHeaders })
  if (req.method !== 'POST') return json({ error: 'Метод не поддерживается' }, 405)

  try {
    const authHeader = req.headers.get('Authorization')
    if (!authHeader) throw new PublicError('Войдите в аккаунт, чтобы создавать сайты', 401)
    const userId = await services.getUserId(authHeader)
    if (!userId) throw new PublicError('Сессия истекла — войдите в аккаунт заново', 401)

    const input = parseInput(await req.json().catch(() => null))
    if (input.siteId && !(await services.siteBelongsToUser(authHeader, input.siteId, userId))) {
      throw new PublicError('Сайт не найден среди ваших сайтов', 404)
    }

    if (!services.unlimitedUsers.has(userId)) {
      const used = await services.countRuns(userId, new Date(Date.now() - DAY_MS))
      if (used >= services.dailyLimit) {
        throw new PublicError('Предел на сегодня исчерпан: сайты по описанию можно создавать ограниченное число раз в сутки. Попробуйте завтра или продолжите в редакторе', 429, 'limit')
      }
    }

    const runId = crypto.randomUUID()
    const result = await generateSite({
      description: input.description,
      business: input.business,
      model: input.model,
      askGigaChat: services.askGigaChat,
      deadlineMs: DEADLINE_MS,
      requestTimeoutMs: REQUEST_TIMEOUT_MS,
      minAttemptMs: MIN_ATTEMPT_MS,
    })

    const rows = logRows(result, {
      runId,
      userId,
      siteId: input.siteId ?? null,
      model: input.model,
      business: input.business ?? null,
      prompt: input.description,
      promptVersion: await promptVersion(result.systemPrompt),
      // Версия промпта без ниши — чтобы сравнивать запуски с разными видами бизнеса
      promptBaseVersion: await promptVersion(buildSystemPrompt()),
      params: services.params,
    })
    try {
      await services.insertLogs(rows)
    } catch (error) {
      // Журнал — для эксперимента; сайт пользователю всё равно отдаём
      console.error('generate-site: журнал не записан', error)
    }

    // Ни одно обращение не дошло до модели — пусть фронтенд повторит позже («в очереди»)
    if (result.outcome === 'busy' && !result.attempts.some((a) => a.reachedModel)) {
      return json({ error: outcomeMessage('busy', null), code: 'busy' }, 503)
    }

    return json({
      runId,
      outcome: result.outcome,
      markdown: result.markdown,
      message: outcomeMessage(result.outcome, result.markdown),
      attempts: result.attempts.length,
    })
  } catch (err) {
    if (err instanceof PublicError) return json({ error: err.message, ...(err.code ? { code: err.code } : {}) }, err.status)
    console.error('generate-site:', err)
    return json({ error: 'Не удалось составить сайт. Попробуйте позже' }, 500)
  }
}
