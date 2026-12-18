/** Управляет одним запуском генерации: запрос, проверка, точечный ремонт и полный повтор. */

import { applyBlockRepair, buildBlockRepairRequest, inspectDsl } from './blocks.ts'
import { buildRepairRequest, decodeModelDsl, recoverModelDsl, type PartialDocument } from './decode.ts'
import { buildSystemPrompt } from './prompt.ts'
import { namesForeignCurrency } from '../domain/price.ts'
import type { DocumentJson } from '../schema/document.ts'
import type { BusinessName } from '../schema/header.ts'
import { validateDocument, type Diagnostic } from '../validate.ts'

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

interface CheckedDocument {
  value: DocumentJson
  diagnostics: Diagnostic[]
  fixedCodes: string[]
}

interface Attempt {
  request: string
  latencyMs: number
  reachedModel: boolean
  error?: string
  reply?: ModelReply
  decodeDiagnostics?: Diagnostic[]
  document?: CheckedDocument
}

export type Outcome = 'valid' | 'blacklist' | 'busy' | 'draft' | 'recovered' | 'error'
type FailureReason =
  | 'invalid-dsl'
  | 'invalid-document'
  | 'deadline'
  | 'length'
  | 'model-error'
  | 'busy'
  | 'unsupported-currency'

export interface GenerationResult {
  outcome: Outcome
  systemPrompt: string
  attempts: Attempt[]
  document: DocumentJson | null
  partial?: PartialDocument
  diagnostics?: Diagnostic[]
  failureReason?: FailureReason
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
  /** Готовый системный промпт для эксперимента. Обычный запуск строит его из вида бизнеса. */
  systemPrompt?: string
}

/**
 * Подбирает сообщение по исходу запуска и причине сбоя. Для полноценного результата возвращает
 * null, для частичного результата или черновика поясняет, что получил пользователь.
 */
export function outcomeMessage(outcome: Outcome, failureReason?: FailureReason): string | null {
  switch (outcome) {
    case 'valid': return null
    case 'recovered': return 'Сайт восстановлен частично. Проверьте разделы и дополните их в редакторе.'
    case 'draft':
    case 'error':
      if (failureReason === 'unsupported-currency') return 'MD Card поддерживает только цены в рублях. Опишите цены в рублях.'
      if (failureReason === 'length') return 'Ответ нейросети обрезан. Подготовить сайт не удалось.'
      if (failureReason === 'model-error' || failureReason === 'deadline') return 'Не удалось получить ответ нейросети. Попробуйте ещё раз.'
      return 'Нейросеть не вернула пригодного содержимого. Попробуйте уточнить описание.'
    case 'blacklist': return 'Нейросеть отказалась составлять сайт по этому описанию. Попробуйте описать бизнес другими словами'
    case 'busy': return 'Нейросеть сейчас занята другим запросом. Попробуйте ещё раз через минуту'
  }
}

function checkDocument(document: DocumentJson): CheckedDocument {
  document.name = document.name.trim()
  return {
    value: document,
    diagnostics: validateDocument(document).map((issue) =>
      issue.code === 'primary-unknown' ? { ...issue, severity: 'error' } : issue),
    fixedCodes: [],
  }
}

function contentSize(value: unknown): number {
  if (typeof value === 'string') return Number(Boolean(value.trim()))
  if (Array.isArray(value)) return value.reduce((size, item) => size + contentSize(item), 0)
  if (value && typeof value === 'object') return Object.entries(value)
    .reduce((size, [key, item]) => size + (key === 'type' ? 0 : contentSize(item)), 0)
  return 0
}

/**
 * Строит сайт по описанию с переданной функцией запроса и общим лимитом времени. Возвращает
 * исход, историю попыток и доступный документ для редактора.
 */
export async function generateSite({
  description, business, model, askGigaChat, deadlineMs,
  requestTimeoutMs = deadlineMs, minAttemptMs = 0, now = Date.now, systemPrompt = buildSystemPrompt({ business }),
}: GenerateOptions): Promise<GenerationResult> {
  const deadline = now() + deadlineMs
  const attempts: Attempt[] = []
  let blockRepairs = 0

  const result = (outcome: Outcome, document: DocumentJson | null = null): GenerationResult =>
    ({ outcome, systemPrompt, attempts, document })

  let best: { attempt: Attempt; recovered: NonNullable<ReturnType<typeof recoverModelDsl>>; size: number } | undefined
  const losesContent = (document: DocumentJson) => best?.recovered.document && contentSize(document) < best.size
  function fallback(failureReason: FailureReason): GenerationResult {
    if (!best) return { ...result('error'), failureReason }
    const { attempt, recovered } = best
    if (recovered.document) {
      attempt.document = {
        value: recovered.document, diagnostics: recovered.diagnostics, fixedCodes: ['partial-recovery'],
      }
    }
    return {
      ...result('recovered', recovered.document), failureReason,
      partial: recovered.partial, diagnostics: recovered.diagnostics,
    }
  }

  if (namesForeignCurrency(description)) return fallback('unsupported-currency')

  function timeForRequest() {
    const remaining = deadline - now()
    return remaining > 0 && (!attempts.length || remaining >= minAttemptMs)
      ? Math.min(requestTimeoutMs, remaining) : 0
  }

  async function ask(request: string, timeoutMs: number) {
    const started = now()
    const attempt: Attempt = { request, reachedModel: true, latencyMs: 0 }
    attempts.push(attempt)
    try {
      attempt.reply = await askGigaChat(model, systemPrompt, request, timeoutMs)
      return { attempt }
    } catch (error) {
      attempt.reachedModel = !(error instanceof ModelNotReachedError)
      attempt.error = error instanceof Error ? error.message : String(error)
      return { attempt, busy: error instanceof ModelNotReachedError && error.reason === 'busy' }
    } finally {
      attempt.latencyMs = now() - started
    }
  }

  function evaluate(attempt: Attempt, source: string, finishReason?: string) {
    const decoded = decodeModelDsl(source)
    if (decoded.diagnostics.length) attempt.decodeDiagnostics = decoded.diagnostics
    const checked = decoded.ok && finishReason !== 'length' ? checkDocument(decoded.document) : undefined
    attempt.document = checked
    if (checked && !checked.diagnostics.some(({ severity }) => severity === 'error')) {
      return { ok: true, document: checked } as const
    }
    const diagnostics = checked?.diagnostics.filter(({ severity }) => severity === 'error') ?? decoded.diagnostics
    const recovered = recoverModelDsl(decoded.source)
    if (recovered) {
      const size = contentSize(recovered.document ?? recovered.partial)
      const named = Boolean(recovered.document)
      const bestNamed = Boolean(best?.recovered.document)
      // Технический критерий сохранения данных. При равном объёме оставляем первый ответ.
      if (!best || (named === bestNamed ? size > best.size : named)) best = { attempt, recovered, size }
    }
    const reason = checked ? 'invalid-document' : 'invalid-dsl'
    return { ok: false, source: decoded.source, diagnostics, reason } as const
  }

  async function repairBlocks(source: string, reason: FailureReason): Promise<GenerationResult | undefined> {
    const plan = inspectDsl(source)
    if (!plan) return
    while (blockRepairs < MAX_BLOCK_REPAIRS) {
      const repairTimeout = timeForRequest()
      if (!repairTimeout) break
      blockRepairs++
      const repair = await ask(buildBlockRepairRequest(description, plan), repairTimeout)
      if (repair.busy) return best ? fallback('busy') : result('busy')
      const response = repair.attempt.reply
      if (!response) break
      if (response.finishReason === 'blacklist') return result('blacklist')
      if (response.finishReason === 'length') {
        repair.attempt.decodeDiagnostics = [{
          severity: 'error', code: 'block-repair-truncated', message: 'Ответ точечного ремонта обрезан.',
        }]
        continue
      }
      const applied = applyBlockRepair(source, plan, response.text)
      if (!applied) {
        repair.attempt.decodeDiagnostics = [{
          severity: 'error', code: 'block-repair-rejected', message: 'Ответ точечного ремонта не прошёл проверку формата или состава замен.',
        }]
        continue
      }
      const checked = evaluate(repair.attempt, applied.source, 'stop')
      if (!checked.ok) continue
      if (losesContent(checked.document.value)) continue
      checked.document.fixedCodes.push('block-repaired')
      // Замена специализированной секции на text сохраняет содержание, но теряет структуру.
      if (applied.downgraded) {
        checked.document.fixedCodes.push('section-downgraded')
        return { ...result('recovered', checked.document.value), failureReason: reason }
      }
      return result('valid', checked.document.value)
    }
  }

  let request = `Описание бизнеса:\n${description}`
  for (let full = 0; full < MAX_ATTEMPTS; full++) {
    const timeout = timeForRequest()
    if (!timeout) return fallback('deadline')
    const { attempt, busy } = await ask(request, timeout)
    if (busy) return best ? fallback('busy') : result('busy')
    const reply = attempt.reply
    if (!reply) return fallback(now() >= deadline ? 'deadline' : 'model-error')
    if (reply.finishReason === 'blacklist') return result('blacklist')

    const first = evaluate(attempt, reply.text, reply.finishReason)
    if (first.ok) {
      if (losesContent(first.document.value)) return fallback('invalid-document')
      return result('valid', first.document.value)
    }
    if (reply.finishReason === 'length') return fallback('length')

    const repaired = await repairBlocks(first.source, first.reason)
    if (repaired) return repaired

    if (full + 1 === MAX_ATTEMPTS) return fallback(first.reason)
    request = buildRepairRequest(description, first.source, first.diagnostics)
  }
  return fallback('invalid-dsl')
}
