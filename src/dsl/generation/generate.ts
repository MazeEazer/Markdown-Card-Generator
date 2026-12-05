import { cleanDocument } from './cleanDocument.ts'
import { buildJsonRepairRequest, decodeModelJson, DRAFT_NAME, recoverDocument } from './decode.ts'
import { buildSystemPrompt } from './prompt.ts'
import { documentSchema, type DocumentJson } from '../schema/document.ts'
import type { BusinessName } from '../schema/frontmatter.ts'
import { checkRoundTrip, serialize, serializeChecked } from '../serialize.ts'
import { validateDocument, validateGeneratedStructure, validateSection, type Diagnostic } from '../validate.ts'

export const GENERATION_PARAMS = {
  // Низкая температура уменьшает разброс между повторами.
  temperature: 0.2,
  maxTokens: 4000,
} as const

export const MAX_ATTEMPTS = 2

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
  document?: ReturnType<typeof prepareDocument>
}

export type Outcome = 'valid' | 'blacklist' | 'busy' | 'recovered' | 'draft'
type FailureReason = 'invalid-json' | 'invalid-dsl' | 'unsupported-currency' | 'deadline' | 'length' | 'model-error' | 'busy'

export interface GenerationResult {
  outcome: Outcome
  systemPrompt: string
  attempts: Attempt[]
  markdown: string | null
  failureReason?: FailureReason
  recovery?: { attempt: number; document: ReturnType<typeof prepareDocument> }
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

export function outcomeMessage(outcome: Outcome, failureReason?: FailureReason): string | null {
  switch (outcome) {
    case 'valid': return null
    case 'recovered': return 'Сайт восстановлен частично. Проверьте разделы и дополните их в редакторе.'
    case 'draft': return failureReason === 'unsupported-currency'
      ? 'Подготовлен пустой черновик. Цены в другой валюте можно указать вручную в тексте.'
      : 'Не удалось подготовить сайт целиком. Создан пустой черновик для заполнения в редакторе.'
    case 'blacklist': return 'Нейросеть отказалась составлять сайт по этому описанию. Попробуйте описать бизнес другими словами'
    case 'busy': return 'Нейросеть сейчас занята другим запросом. Попробуйте ещё раз через минуту'
  }
}

function prepareDocument(document: DocumentJson, description: string, fixedCodes: string[], recovering = false) {
  cleanDocument(document, description, fixedCodes, !recovering)
  if (recovering) {
    document.sections = document.sections.filter((section) => {
      try {
        if (validateSection(section).some(({ severity }) => severity === 'error')) throw new Error('Невалидный раздел')
        serializeChecked({ name: DRAFT_NAME, sections: [section] })
        return true
      } catch {
        fixedCodes.push('recovery-section-invalid')
        return false
      }
    })
  }
  const diagnostics = [...validateGeneratedStructure(document), ...validateDocument(document)]
  let markdown = ''
  try {
    markdown = serialize(document)
    checkRoundTrip(document, markdown)
  } catch {
    diagnostics.push({ severity: 'error', code: 'dsl-roundtrip', message: 'Разметка меняет структуру исходного документа' })
  }
  return { markdown, diagnostics, fixedCodes }
}

const emptyDraft = prepareDocument(documentSchema.parse({ name: DRAFT_NAME, sections: [] }), '', [])
if (emptyDraft.diagnostics.some(({ severity }) => severity === 'error')) throw new Error('Невалидный шаблон черновика')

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
  let best: GenerationResult['recovery']
  let bestScore = 0
  function finish(outcome: Outcome, markdown: string | null = null): GenerationResult {
    return { outcome, systemPrompt, attempts, markdown }
  }

  function fallback(reason: FailureReason): GenerationResult {
    const recovery = reason === 'unsupported-currency' ? undefined : best
    return {
      ...finish(recovery ? 'recovered' : 'draft', recovery?.document.markdown ?? emptyDraft.markdown),
      failureReason: reason, recovery,
    }
  }

  function considerRecovery(raw: unknown) {
    const recovered = recoverDocument(raw, description)
    if (!recovered) return
    if (business) recovered.business = business
    const document = prepareDocument(recovered, description, [], true)
    if (document.markdown === emptyDraft.markdown || document.diagnostics.some(({ severity }) => severity === 'error')) return
    // Считаем только данные, оставшиеся после всех проверок. При равенстве сохраняем первый вариант.
    const score = 1 + Number(recovered.name !== DRAFT_NAME) + Number(Boolean(recovered.phone)) +
      recovered.sections.reduce((total, section) => {
        if ('items' in section) return total + section.items.reduce((fields, item) => fields + Object.keys(item).length, 0)
        if (section.type === 'table') return total + section.rows.length
        if (section.type === 'hours') return total + section.lines.length
        return total + 1
      }, 0)
    if (score > bestScore) {
      best = { attempt: attempts.length, document }
      bestScore = score
    }
  }

  for (let attemptNumber = 1; attemptNumber <= MAX_ATTEMPTS; attemptNumber++) {
    const started = now()
    const remaining = deadline - started
    if (remaining <= 0 || (attemptNumber > 1 && remaining < minAttemptMs)) return fallback('deadline')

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
      if (notReached && error.reason === 'busy') return best ? fallback('busy') : finish('busy')
      return fallback(now() >= deadline ? 'deadline' : 'model-error')
    }

    const attempt: Attempt = { request: userMessage, reachedModel: true, latencyMs: now() - started, reply }
    attempts.push(attempt)
    if (reply.finishReason === 'blacklist') return finish('blacklist')

    const decoded = decodeModelJson(reply.text, description)
    if (decoded.diagnostics.length) attempt.jsonDiagnostics = decoded.diagnostics
    if (!decoded.ok) {
      if (decoded.unsupportedCurrency) return fallback('unsupported-currency')
      considerRecovery(decoded.raw)
      if (attemptNumber === MAX_ATTEMPTS) {
        const reason = reply.finishReason === 'length' ? 'length' : 'invalid-json'
        return fallback(reason)
      }
      userMessage = buildJsonRepairRequest(description, decoded.source, decoded.diagnostics)
      continue
    }

    const { document, fixedCodes } = decoded
    if (business) document.business = business
    if (reply.finishReason === 'length') {
      considerRecovery(decoded.raw)
      return fallback('length')
    }
    attempt.document = prepareDocument(document, description, fixedCodes)
    const { diagnostics, markdown } = attempt.document
    if (diagnostics.some(({ severity }) => severity === 'error')) {
      considerRecovery(decoded.raw)
      return fallback('invalid-dsl')
    }
    return finish('valid', markdown)
  }

  return fallback('invalid-json')
}
