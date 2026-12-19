/** Управляет одним запуском генерации: запрос, проверка, точечный ремонт и полный повтор. */

import { applyBlockRepair, buildBlockRepairRequest, inspectDsl } from './blocks.ts'
import { buildRepairRequest, recoverSources, checkModelDsl } from './decode.ts'
import { buildSystemPrompt } from './prompt.ts'
import { namesForeignCurrency } from '../domain/price.ts'
import type { DocumentJson } from '../schema/document.ts'
import type { BusinessName } from '../schema/header.ts'
import { type Diagnostic } from '../validate.ts'

export const GENERATION_PARAMS = {
  // Низкая температура уменьшает разброс между повторами.
  temperature: 0.2,
  maxTokens: 4000,
} as const

export const MAX_ATTEMPTS = 2
/** Точечных запросов на ремонт сломанных секций — не больше двух на весь запуск. */
export const MAX_BLOCK_REPAIRS = 2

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

interface ModelReply {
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

/**
 * Отличает сбой до обращения к модели от ошибки ответа. Причина busy позволяет сообщить о
 * занятости, а журнал учитывает, дошёл ли запрос.
 */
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
  decodeDiagnostics?: Diagnostic[]
  source?: string
}

export type Outcome = 'success' | 'recovered' | 'error'
type FailureReason = 'invalid-dsl' | 'invalid-document' | 'deadline' | 'length'
  | 'model-error' | 'busy' | 'unsupported-currency' | 'refused'

export type GenerationResult = {
  systemPrompt: string
  attempts: Attempt[]
} & (
  | { outcome: 'success' | 'recovered'; document: DocumentJson; diagnostics: Diagnostic[]
      selectedAttempt: number; fixedCodes: string[]; failureReason?: FailureReason }
  | { outcome: 'error'; document: null; failureReason: FailureReason }
)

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
  /** Готовый системный промпт для эксперимента. Обычный запуск строит его из вида бизнеса. */
  systemPrompt?: string
}

/**
 * Подбирает сообщение по исходу запуска и причине сбоя. Для полноценного результата возвращает
 * null, для частичного результата поясняет, что получил пользователь.
 */
export function outcomeMessage(outcome: Outcome, failureReason?: FailureReason): string | null {
  if (outcome === 'success') return null
  if (outcome === 'recovered') return 'Сайт восстановлен частично. Проверьте содержимое перед публикацией'
  switch (failureReason) {
    case 'busy': return 'Нейросеть сейчас занята другим запросом. Попробуйте ещё раз через минуту'
    case 'refused': return 'Нейросеть отказалась составлять сайт по этому описанию.'
    case 'unsupported-currency': return 'MD Card поддерживает только цены в рублях. Опишите цены в рублях.'
    case 'length': return 'Ответ нейросети обрезан. Подготовить сайт не удалось.'
    case 'model-error':
    case 'deadline': return 'Не удалось получить ответ нейросети. Попробуйте ещё раз.'
    default: return 'Нейросеть не вернула пригодного содержимого. Попробуйте уточнить описание.'
  }
}

export async function generateSite({
  description, business, model, askGigaChat, deadlineMs,
  requestTimeoutMs = deadlineMs, minAttemptMs = 0, now = Date.now, systemPrompt = buildSystemPrompt({ business }),
}: GenerateOptions): Promise<GenerationResult> {
  const deadline = now() + deadlineMs
  const attempts: Attempt[] = []
  const trace = { systemPrompt, attempts }
  const error = (failureReason: FailureReason): GenerationResult =>
    ({ ...trace, outcome: 'error', document: null, failureReason })

  if (namesForeignCurrency(description)) return error('unsupported-currency')

  let blockRepairs = 0
  let reason: FailureReason = 'invalid-dsl'
  let request = `Описание бизнеса:\n${description}`

  async function ask(request: string) {
    const started = now()
    const remaining = deadline - started
    if (remaining <= 0 || (attempts.length && remaining < minAttemptMs)) return
    const attempt: Attempt = { request, reachedModel: true, latencyMs: 0 }
    attempts.push(attempt)
    try {
      attempt.reply = await askGigaChat(model, systemPrompt, request, Math.min(remaining, requestTimeoutMs))
      return { attempt, reason: attempt.reply.finishReason === 'blacklist' ? 'refused' : undefined } as const
    } catch (error) {
      attempt.reachedModel = !(error instanceof ModelNotReachedError)
      attempt.error = error instanceof Error ? error.message : String(error)
      return { attempt, reason: error instanceof ModelNotReachedError && error.reason === 'busy'
        ? 'busy' : now() >= deadline ? 'deadline' : 'model-error' } as const
    } finally {
      attempt.latencyMs = now() - started
    }
  }

  function check(attempt: Attempt, source: string) {
    const checked = checkModelDsl(source)
    attempt.source = checked.source
    attempt.decodeDiagnostics = checked.diagnostics
    return checked
  }

  function accepted(document: DocumentJson, diagnostics: Diagnostic[], fixedCodes: string[] = []): GenerationResult {
    const downgraded = fixedCodes.includes('section-downgraded')
    const common = { ...trace, document, fixedCodes, selectedAttempt: attempts.length }
    if (!downgraded) return { ...common, outcome: 'success', diagnostics }
    return { ...common, outcome: 'recovered', failureReason: reason, diagnostics: [...diagnostics, {
      severity: 'warning', code: 'section-downgraded', message: 'Повреждённая секция сохранена как обычный текст.',
    }] }
  }

  full: for (let index = 0; index < MAX_ATTEMPTS; index++) {
    const call = await ask(request)
    if (call?.reason === 'refused') return error('refused')
    if (!call?.attempt.reply) {
      reason = call?.reason ?? 'deadline'
      break
    }
    const { attempt } = call
    const reply = call.attempt.reply
    const first = check(attempt, reply.text)
    if (reply.finishReason === 'length') {
      reason = 'length'
      break
    }
    if (first.ok) return accepted(first.document, first.diagnostics)

    reason = first.reason
    const plan = inspectDsl(first.source)
    while (plan && blockRepairs < MAX_BLOCK_REPAIRS) {
      const repair = await ask(buildBlockRepairRequest(description, plan))
      if (!repair) break
      blockRepairs++
      if (repair.reason === 'refused') return error('refused')
      if (repair.reason === 'busy') {
        reason = 'busy'
        break full
      }
      const replacement = repair.attempt.reply
      if (!replacement) break
      const applied = replacement.finishReason === 'length' ? null : applyBlockRepair(first.source, plan, replacement.text)
      if (!applied) {
        repair.attempt.decodeDiagnostics = [replacement.finishReason === 'length'
          ? { severity: 'error', code: 'block-repair-truncated', message: 'Ответ точечного ремонта обрезан.' }
          : { severity: 'error', code: 'block-repair-rejected', message: 'Ответ точечного ремонта не прошёл проверку формата или состава замен.' }]
        continue
      }
      const repaired = check(repair.attempt, applied.source)
      if (repaired.ok) return accepted(repaired.document, repaired.diagnostics,
        applied.downgraded ? ['block-repaired', 'section-downgraded'] : ['block-repaired'])
    }
    request = buildRepairRequest(description, first.source, first.diagnostics.filter(({ severity }) => severity === 'error'))
  }

  const recovered = recoverSources(attempts.map(({ source }, index) => ({ source, index: index + 1 })))
  return recovered
    ? { ...trace, ...recovered, outcome: 'recovered', failureReason: reason }
    : error(reason)
}
