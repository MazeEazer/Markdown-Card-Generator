import { cleanDocument } from './cleanDocument.ts'
import { buildJsonRepairRequest, decodeModelJson } from './decode.ts'
import { buildSystemPrompt } from './prompt.ts'
import type { BusinessName } from '../schema/frontmatter.ts'
import { checkRoundTrip, serialize } from '../serialize.ts'
import { validateDocument, validateGeneratedStructure, type Diagnostic } from '../validate.ts'

/** Параметры генерации — в одном месте: одинаковы для всех запусков и пишутся в журнал. */
export const GENERATION_PARAMS = {
  /** Низкая — чтобы повторный запуск того же описания давал похожий результат */
  temperature: 0.2,
  /** Сайт-визитка с запасом умещается; больше — признак того, что модель «зациклилась» */
  maxTokens: 4000,
} as const

export const MAX_ATTEMPTS = 2

/**
 * Модели для генерации (доступны у физлица). Первая — по умолчанию: GigaChat-3-Ultra по итогам эксперимента 1
 * (PLAN.md, этап 7); остальные оставлены для экспериментов.
 */
export const GENERATION_MODELS = [
  'GigaChat-3-Ultra',
  'GigaChat-2-Pro',
  'GigaChat-2',
  'GigaChat-2-Max',
  'GigaChat-3-Lightning',
  'GigaChat-3-Pro',
] as const
export type GenerationModel = (typeof GENERATION_MODELS)[number]
export const DEFAULT_MODEL: GenerationModel = GENERATION_MODELS[0]

/** Длина описания бизнеса в символах — одинаково проверяют форма и Edge Function. */
export const DESCRIPTION_LIMITS = { min: 10, max: 3000 } as const

export interface ModelReply {
  text: string
  /** stop — ответ закончен; length — обрезан по maxTokens; blacklist — сработал фильтр GigaChat */
  finishReason?: string
  tokensIn?: number
  tokensOut?: number
  /** Входные токены, взятые из кэша промпта: в tokensIn они не входят */
  tokensPrecached?: number
  /** Имя модели из ответа API — проверка, что ответила запрошенная модель */
  responseModel?: string
}

export type ChatModel = (
  model: GenerationModel, systemPrompt: string, request: string, timeoutMs: number,
) => Promise<ModelReply>

export class ModelNotReachedError extends Error {
  readonly reason: 'busy' | 'unavailable'
  constructor(message: string, reason: 'busy' | 'unavailable') {
    super(message)
    this.reason = reason
  }
}

interface Attempt {
  request: string
  latencyMs: number
  reachedModel: boolean
  error?: string
  reply?: ModelReply
  jsonDiagnostics?: Diagnostic[]
  document?: { markdown: string; diagnostics: Diagnostic[]; fixedCodes: string[] }
}

export type Outcome = 'valid' | 'invalid-json' | 'invalid-dsl' | 'unsupported-currency' | 'deadline' | 'blacklist' | 'length' | 'busy' | 'model-error'

export interface GenerationResult {
  outcome: Outcome
  systemPrompt: string
  attempts: Attempt[]
  markdown: string | null
}

export interface GenerateOptions {
  description: string
  business?: BusinessName
  model: GenerationModel
  askGigaChat: ChatModel
  /** Общее время на весь цикл, мс */
  deadlineMs: number
  /** Предел одного запроса к нейросети, мс; фактический — не больше времени до дедлайна */
  requestTimeoutMs?: number
  /** Новую попытку не начинать, если до дедлайна осталось меньше, мс: ответ всё равно не успеет */
  minAttemptMs?: number
  /** Часы — подменяются в тестах */
  now?: () => number
}

export function outcomeMessage(outcome: Outcome, markdown: string | null): string | null {
  switch (outcome) {
    case 'valid': return null
    case 'blacklist': return 'Нейросеть отказалась составлять сайт по этому описанию. Попробуйте описать бизнес другими словами'
    case 'length': return markdown
      ? 'Ответ нейросети оборвался — проверьте, все ли разделы на месте'
      : 'Ответ нейросети оборвался. Сократите описание и попробуйте ещё раз'
    case 'deadline': return 'Нейросеть отвечала слишком долго. Попробуйте ещё раз через минуту'
    case 'busy': return 'Нейросеть сейчас занята другим запросом. Попробуйте ещё раз через минуту'
    case 'unsupported-currency': return 'MD Card поддерживает только цены в рублях. Для сайта с другой валютой укажите цены вручную в тексте'
    case 'invalid-dsl': return 'Не удалось перенести ответ в разметку сайта. Упростите описание и попробуйте ещё раз'
    default: return 'Не получилось составить сайт по описанию. Попробуйте ещё раз или опишите бизнес подробнее'
  }
}

export async function generateSite({
  description,
  business,
  model,
  askGigaChat,
  deadlineMs,
  requestTimeoutMs = deadlineMs,
  minAttemptMs = 0,
  now = Date.now,
}: GenerateOptions): Promise<GenerationResult> {
  const systemPrompt = buildSystemPrompt({ business })
  const deadline = now() + deadlineMs
  const attempts: Attempt[] = []
  let userMessage = `Описание бизнеса:\n${description}`
  function finish(outcome: Outcome, markdown: string | null = null): GenerationResult {
    return { outcome, systemPrompt, attempts, markdown }
  }

  for (let attemptNumber = 1; attemptNumber <= MAX_ATTEMPTS; attemptNumber++) {
    const started = now()
    const remaining = deadline - started
    if (remaining <= 0 || (attemptNumber > 1 && remaining < minAttemptMs)) return finish('deadline')

    const timeoutMs = Math.min(requestTimeoutMs, remaining)
    let reply: ModelReply
    try {
      reply = await askGigaChat(model, systemPrompt, userMessage, timeoutMs)
    } catch (error) {
      const notReached = error instanceof ModelNotReachedError
      attempts.push({
        request: userMessage, reachedModel: !notReached, latencyMs: now() - started,
        error: error instanceof Error ? error.message : String(error),
      })
      if (notReached && error.reason === 'busy') return finish('busy')
      return finish(now() >= deadline ? 'deadline' : 'model-error')
    }

    const attempt: Attempt = { request: userMessage, reachedModel: true, latencyMs: now() - started, reply }
    attempts.push(attempt)
    if (reply.finishReason === 'blacklist') return finish('blacklist')

    // Декодер выделяет JSON из ответа и проверяет его схемой Zod.
    const decoded = decodeModelJson(reply.text, description)
    if (!decoded.ok) {
      attempt.jsonDiagnostics = decoded.diagnostics
      if (decoded.unsupportedCurrency) return finish('unsupported-currency')
      if (attemptNumber === MAX_ATTEMPTS) return finish(reply.finishReason === 'length' ? 'length' : 'invalid-json')
      userMessage = buildJsonRepairRequest(description, decoded.source, decoded.diagnostics)
      continue
    }

    const { document, fixedCodes } = decoded
    if (business) document.business = business
    cleanDocument(document, description, fixedCodes)
    const diagnostics = [...validateGeneratedStructure(document), ...validateDocument(document)]
    const markdown = serialize(document)
    try {
      checkRoundTrip(document, markdown)
    } catch {
      diagnostics.push({ severity: 'error', code: 'dsl-roundtrip', message: 'Разметка меняет структуру исходного документа' })
    }
    attempt.document = { markdown, diagnostics, fixedCodes }
    if (diagnostics.some(({ severity }) => severity === 'error')) return finish('invalid-dsl')
    return finish(reply.finishReason === 'length' ? 'length' : 'valid', markdown)
  }

  return finish('invalid-json')
}
