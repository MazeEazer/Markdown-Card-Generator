import { planBlockRepair, readReplacements, replaceBlocks, type RepairStrategy } from './blockRepair.ts'
import { cleanDocument } from './cleanDocument.ts'
import { buildRepairRequest, decodeModelDsl, decodeModelJson, DRAFT_NAME, recoverDocument } from './decode.ts'
import { buildSystemPrompt } from './prompt.ts'
import { documentSchema, type DocumentJson } from '../schema/document.ts'
import type { BusinessName } from '../schema/header.ts'
import { normalizeRating } from '../domain/rating.ts'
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

export class ModelNotReachedError extends Error {
  readonly reason: 'busy' | 'unavailable'
  constructor(message: string, reason: 'busy' | 'unavailable') {
    super(message)
    this.reason = reason
  }
}

interface Attempt {
  request: string
  repair?: { strategy: RepairStrategy; blocks: number[]; system: string }
  latencyMs: number
  reachedModel: boolean
  error?: string
  reply?: ModelReply
  decodeDiagnostics?: Diagnostic[]
  document?: ReturnType<typeof prepareDocument>
}

export type Outcome = 'valid' | 'blacklist' | 'busy' | 'recovered' | 'draft'
type FailureReason = 'invalid-dsl' | 'invalid-json' | 'invalid-document' | 'unsupported-currency' | 'deadline' | 'length' | 'model-error' | 'busy'

export interface GenerationResult {
  outcome: Outcome
  systemPrompt: string
  attempts: Attempt[]
  document: DocumentJson | null
  failureReason?: FailureReason
  recovery?: { attempt: number; document: ReturnType<typeof prepareDocument> }
}

export interface GenerateOptions {
  /** JSON используется для воспроизведения архивных ответов. */
  format?: 'json' | 'dsl'
  repairStrategy?: RepairStrategy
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
      const valid = !validateSection(section).some(({ severity }) => severity === 'error')
      if (!valid) fixedCodes.push('recovery-section-invalid')
      return valid
    })
  }
  const diagnostics = [...validateGeneratedStructure(document), ...validateDocument(document)]
  document.name = document.name.trim()
  for (const section of document.sections) {
    if (section.type !== 'reviews') continue
    for (const review of section.items) {
      const rating = review.rating && normalizeRating(review.rating)
      if (rating) review.rating = String(rating)
    }
  }
  return { value: document, diagnostics, fixedCodes }
}

const emptyDraft = prepareDocument(documentSchema.parse({ name: DRAFT_NAME, sections: [] }), '', [])
if (emptyDraft.diagnostics.some(({ severity }) => severity === 'error')) throw new Error('Невалидный шаблон черновика')

export async function generateSite({
  format = 'dsl',
  repairStrategy = 'full',
  description,
  business,
  model,
  askGigaChat,
  deadlineMs,
  requestTimeoutMs = deadlineMs,
  minAttemptMs = 0,
  now = Date.now,
}: GenerateOptions): Promise<GenerationResult> {
  const systemPrompt = buildSystemPrompt({ business, format })
  const decode = format === 'dsl' ? decodeModelDsl : decodeModelJson
  const invalidAnswer = format === 'dsl' ? 'invalid-dsl' : 'invalid-json'
  const deadline = now() + deadlineMs
  const attempts: Attempt[] = []
  let userMessage = `Описание бизнеса:\n${description}`
  let best: GenerationResult['recovery']
  let bestScore = 0
  function finish(outcome: Outcome, document: DocumentJson | null = null): GenerationResult {
    return { outcome, systemPrompt, attempts, document }
  }

  function fallback(reason: FailureReason): GenerationResult {
    const recovery = reason === 'unsupported-currency' ? undefined : best
    return {
      ...finish(recovery ? 'recovered' : 'draft', recovery?.document.value ?? emptyDraft.value),
      failureReason: reason, recovery,
    }
  }

  function considerRecovery(raw: unknown) {
    const recovered = recoverDocument(raw, description)
    if (!recovered) return
    if (business) recovered.business = business
    const document = prepareDocument(recovered, description, [], true)
    if (JSON.stringify(recovered) === JSON.stringify(emptyDraft.value) || document.diagnostics.some(({ severity }) => severity === 'error')) return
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

  async function requestModel(system: string, request: string, repair?: Attempt['repair']) {
    const started = now()
    const remaining = deadline - started
    if (remaining <= 0 || (attempts.length && remaining < minAttemptMs)) return { failure: 'deadline' as const }
    try {
      const reply = await askGigaChat(model, system, request, Math.min(requestTimeoutMs, remaining))
      const attempt: Attempt = { request, repair, reachedModel: true, latencyMs: now() - started, reply }
      attempts.push(attempt)
      return { attempt, reply }
    } catch (error) {
      const notReached = error instanceof ModelNotReachedError
      attempts.push({ request, repair, reachedModel: !notReached, latencyMs: now() - started,
        error: error instanceof Error ? error.message : String(error) })
      const failure: FailureReason = notReached && error.reason === 'busy' ? 'busy' : now() >= deadline ? 'deadline' : 'model-error'
      return { failure }
    }
  }

  async function repairByBlock(source: string) {
    if (format !== 'dsl' || attempts.length !== 1) return
    const plan = planBlockRepair(source, description, repairStrategy)
    if (!plan) return
    const changes: { start: number; end: number; raw: string }[] = []
    const codes = [...plan.localCodes]
    let last: Attempt | undefined
    const preserveProgress = () => {
      if (changes.length) considerRecovery(decode(replaceBlocks(plan.source, changes), description).raw)
    }
    for (const group of plan.groups) {
      const result = await requestModel(group.system, group.request, {
        strategy: repairStrategy, blocks: group.targets.map(({ index }) => index + 1), system: group.system,
      })
      if (!result.reply) {
        preserveProgress()
        return fallback(result.failure)
      }
      last = result.attempt
      if (result.reply.finishReason === 'blacklist') return finish('blacklist')
      const replacements = result.reply.finishReason === 'length' ? undefined : readReplacements(result.reply.text, group.targets)
      if (!replacements) {
        last.decodeDiagnostics = [{ severity: 'error', code: 'repair-blocks', message: 'Нарушены границы, число или типы исправляемых блоков.' }]
        preserveProgress()
        return fallback(result.reply.finishReason === 'length' ? 'length' : invalidAnswer)
      }
      changes.push(...replacements.changes)
      codes.push(...replacements.codes)
    }
    const combined = decode(replaceBlocks(plan.source, changes), description)
    if (combined.diagnostics.length) last!.decodeDiagnostics = combined.diagnostics
    if (!combined.ok) {
      if (combined.unsupportedCurrency) return fallback('unsupported-currency')
      considerRecovery(combined.raw)
      return fallback(invalidAnswer)
    }
    if (business) combined.document.business = business
    const prepared = prepareDocument(combined.document, description, [...new Set(codes), ...combined.fixedCodes])
    last!.document = prepared
    if (prepared.diagnostics.some(({ severity }) => severity === 'error')) {
      considerRecovery(combined.raw)
      return fallback('invalid-document')
    }
    return finish('valid', prepared.value)
  }

  for (let attemptNumber = 1; attemptNumber <= MAX_ATTEMPTS; attemptNumber++) {
    const result = await requestModel(systemPrompt, userMessage)
    if (!result.reply) return result.failure === 'busy' && !best ? finish('busy') : fallback(result.failure)
    const { reply, attempt } = result
    if (reply.finishReason === 'blacklist') return finish('blacklist')

    const decoded = decode(reply.text, description, reply.finishReason)
    if (decoded.diagnostics.length) attempt.decodeDiagnostics = decoded.diagnostics
    if (!decoded.ok) {
      if (decoded.unsupportedCurrency) return fallback('unsupported-currency')
      considerRecovery(decoded.raw)
      if (attemptNumber === MAX_ATTEMPTS) {
        const reason = reply.finishReason === 'length' ? 'length' : invalidAnswer
        return fallback(reason)
      }
      if (reply.finishReason !== 'length') {
        const repaired = await repairByBlock(decoded.source)
        if (repaired) return repaired
      }
      userMessage = buildRepairRequest(description, decoded.source, decoded.diagnostics, format)
      continue
    }

    const { document, fixedCodes } = decoded
    if (business) document.business = business
    if (reply.finishReason === 'length') {
      considerRecovery(decoded.raw)
      return fallback('length')
    }
    attempt.document = prepareDocument(document, description, fixedCodes)
    const { diagnostics, value } = attempt.document
    if (diagnostics.some(({ severity }) => severity === 'error')) {
      considerRecovery(decoded.raw)
      const repaired = await repairByBlock(reply.text.trim())
      if (repaired) return repaired
      if (attemptNumber === 1 && format === 'dsl' && repairStrategy !== 'full') {
        userMessage = buildRepairRequest(description, reply.text, diagnostics, format)
        continue
      }
      return fallback('invalid-document')
    }
    return finish('valid', value)
  }

  return fallback(invalidAnswer)
}
