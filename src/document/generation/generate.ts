import { buildBlockRepairRequest, canRepair, downgradeInvalidSections, inspectDsl, mergeBlockRepairs, parseBlockRepairs, preservesBlockFacts } from './blocks.ts'
import { cleanDocument } from './cleanDocument.ts'
import { buildRepairRequest, decodeModelDsl, decodeModelJson, DRAFT_NAME, recoverDocument } from './decode.ts'
import { buildSystemPrompt } from './prompt.ts'
import { documentSchema, type DocumentJson } from '../schema/document.ts'
import type { BusinessName, ContactName } from '../schema/header.ts'
import { normalizeRating } from '../domain/rating.ts'
import { validateDocument, validateGeneratedStructure, validateSection, type Diagnostic } from '../validate.ts'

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
  document?: ReturnType<typeof prepareDocument>
}

type BlockRepair =
  | { kind: 'valid'; source: string; attempt: number; downgraded: boolean; codes: string[] }
  | { kind: 'blacklist' | 'busy' | 'failed' }

type RepairApplication =
  | { accepted: GenerationResult; stop?: never }
  | { stop: GenerationResult; accepted?: never }
  | { accepted?: never; stop?: never }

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
  postprocessingAudit?: Parameters<typeof cleanDocument>[4]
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

function prepareDocument(document: DocumentJson, description: string, fixedCodes: string[], recovering = false, audit?: Parameters<typeof cleanDocument>[4]) {
  cleanDocument(document, description, fixedCodes, !recovering, audit)
  if (recovering) {
    document.sections = document.sections.filter((section) => {
      const valid = !validateSection(section).some(({ severity }) => severity === 'error')
      if (!valid) fixedCodes.push('recovery-section-invalid')
      return valid
    })
  }
  const diagnostics = [...validateGeneratedStructure(document), ...validateDocument(document, audit?.legacyPlaceholders)]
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
  postprocessingAudit,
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
  // Подтверждённые контакты из уже обработанных вариантов: ремонт не должен их терять.
  const preserved = { phone: undefined as string | undefined, contacts: {} as Partial<Record<ContactName, string>> }
  function rememberContacts(document: DocumentJson): void {
    if (document.phone) preserved.phone = document.phone
    for (const [key, value] of Object.entries(document.contacts ?? {}) as [ContactName, string | undefined][]) {
      if (value) preserved.contacts[key] = value
    }
  }
  function restoreContacts(document: DocumentJson, fixedCodes: string[]): void {
    if (!document.phone && preserved.phone) {
      document.phone = preserved.phone
      fixedCodes.push('contact-preserved')
    }
    const entries = Object.entries(preserved.contacts) as [ContactName, string][]
    if (!entries.length) return
    document.contacts ??= {}
    for (const [key, value] of entries) {
      if (document.contacts[key]) continue
      document.contacts[key] = value
      fixedCodes.push('contact-preserved')
    }
  }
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
    const recovered = recoverDocument(raw, description, format === 'json')
    if (!recovered) return
    if (business) recovered.business = business
    const document = prepareDocument(recovered, description, [], true, {
      mode: 'current', ...postprocessingAudit, legacyPlaceholders: format === 'json',
    })
    rememberContacts(document.value)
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

  let blockRepairsLeft = format === 'dsl' ? MAX_BLOCK_REPAIRS : 0

  /**
   * Ремонтирует только секции с ошибками, пока цела шапка. Если модель не
   * справилась, содержание сломанного блока сохраняется обычным текстом.
   * Если повреждение не локализуется, возвращает failed — тогда сработает
   * обычный полный повтор.
   */
  async function repairBlocks(source: string): Promise<BlockRepair> {
    let current = source
    const codes: string[] = []
    while (blockRepairsLeft > 0) {
      const { layout, invalid } = inspectDsl(current)
      if (!invalid.length) return { kind: 'valid', source: current, attempt: attempts.length, downgraded: false,
        codes: codes.length ? ['block-repaired', ...codes] : [] }
      if (!layout.header || !canRepair(layout, invalid)) return { kind: 'failed' }

      const remaining = deadline - now()
      if (remaining <= 0 || (attempts.length > 0 && remaining < minAttemptMs)) break
      const request = buildBlockRepairRequest(description, layout.header, invalid)
      const started = now()
      const timeoutMs = Math.min(requestTimeoutMs, remaining)
      let reply: ModelReply
      try {
        reply = await askGigaChat(model, systemPrompt, request, timeoutMs)
      } catch (error) {
        const notReached = error instanceof ModelNotReachedError
        attempts.push({
          request, reachedModel: !notReached, latencyMs: now() - started,
          error: error instanceof Error ? error.message : String(error),
        })
        if (notReached && error.reason === 'busy') return { kind: 'busy' }
        return { kind: 'failed' }
      }
      blockRepairsLeft--
      attempts.push({ request, reachedModel: true, latencyMs: now() - started, reply })
      if (reply.finishReason === 'blacklist') return { kind: 'blacklist' }

      const replacements = parseBlockRepairs(reply.text, invalid)
      if (!replacements) continue
      // Ответ модели принимается, только если не растерял числа и ссылки блока.
      if (invalid.some((item, index) => !preservesBlockFacts(item.block.source, replacements[index]))) continue
      const merged = mergeBlockRepairs(current, invalid, replacements)
      if (!merged) continue
      current = merged
      codes.push('block-repaired')
    }

    const { invalid } = inspectDsl(current)
    if (!invalid.length) return { kind: 'valid', source: current, attempt: attempts.length, downgraded: false,
      codes: [...new Set(codes)] }
    const downgraded = downgradeInvalidSections(current, invalid)
    if (!downgraded || inspectDsl(downgraded.source).invalid.length) return { kind: 'failed' }
    return { kind: 'valid', source: downgraded.source, attempt: attempts.length, downgraded: true,
      codes: [...new Set([...codes, ...downgraded.codes])] }
  }

  async function applyBlockRepair(source: string, reason: FailureReason): Promise<RepairApplication> {
    const repaired = await repairBlocks(source)
    if (repaired.kind !== 'valid') {
      if (repaired.kind === 'blacklist') return { stop: finish('blacklist') }
      if (repaired.kind === 'busy') return { stop: best ? fallback('busy') : finish('busy') }
      return {}
    }

    const decoded = decodeModelDsl(repaired.source, description, 'stop')
    if (!decoded.ok) {
      considerRecovery(decoded.raw)
      return {}
    }
    if (business) decoded.document.business = business
    restoreContacts(decoded.document, decoded.fixedCodes)
    const prepared = prepareDocument(decoded.document, description,
      [...new Set([...decoded.fixedCodes, ...repaired.codes])], false, {
        mode: 'gentle', ...postprocessingAudit, legacyPlaceholders: false,
      })
    rememberContacts(prepared.value)
    if (prepared.diagnostics.some(({ severity }) => severity === 'error')) {
      considerRecovery(decoded.raw)
      return {}
    }
    const index = Math.min(attempts.length, Math.max(1, repaired.attempt))
    attempts[index - 1].document = prepared
    return {
      accepted: repaired.downgraded
        ? { ...finish('recovered', prepared.value), failureReason: reason }
        : finish('valid', prepared.value),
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

    const decoded = decode(reply.text, description, reply.finishReason)
    if (decoded.diagnostics.length) attempt.decodeDiagnostics = decoded.diagnostics
    if (!decoded.ok) {
      if (decoded.unsupportedCurrency) return fallback('unsupported-currency')
      considerRecovery(decoded.raw)
      if (format === 'dsl' && reply.finishReason !== 'length' && blockRepairsLeft > 0) {
        const repaired = await applyBlockRepair(decoded.source, invalidAnswer)
        if (repaired.stop) return repaired.stop
        if (repaired.accepted) return repaired.accepted
      }
      if (attemptNumber === MAX_ATTEMPTS) {
        const reason = reply.finishReason === 'length' ? 'length' : invalidAnswer
        return fallback(reason)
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
    restoreContacts(document, fixedCodes)
    attempt.document = prepareDocument(document, description, fixedCodes, false, {
      mode: format === 'dsl' ? 'gentle' : 'current',
      ...postprocessingAudit, legacyPlaceholders: format === 'json',
    })
    rememberContacts(attempt.document.value)
    const { diagnostics, value } = attempt.document
    if (diagnostics.some(({ severity }) => severity === 'error')) {
      considerRecovery(decoded.raw)
      if (format === 'dsl' && reply.finishReason !== 'length' && blockRepairsLeft > 0) {
        const repaired = await applyBlockRepair(decoded.source, 'invalid-document')
        if (repaired.stop) return repaired.stop
        if (repaired.accepted) return repaired.accepted
      }
      if (format === 'dsl' && attemptNumber < MAX_ATTEMPTS) {
        userMessage = buildRepairRequest(description, reply.text, diagnostics.filter(({ severity }) => severity === 'error'), format)
        continue
      }
      return fallback('invalid-document')
    }
    return finish('valid', value)
  }

  return fallback(invalidAnswer)
}
