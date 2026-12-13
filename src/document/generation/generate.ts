/** Управляет одним запуском генерации от первого запроса до возврата сайта, частичного результата или черновика. */

import { buildBlockRepairRequest, downgradeInvalidSections, inspectDsl, mergeBlockRepairs, parseBlockRepairs } from './blocks.ts'
import { cleanDocument } from './cleanDocument.ts'
import { buildRepairRequest, decodeModelDsl, DRAFT_NAME, recoverDocument } from './decode.ts'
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
  document?: ReturnType<typeof prepareDocument>
}

export type Outcome = 'valid' | 'blacklist' | 'busy' | 'recovered' | 'draft'
type FailureReason = 'invalid-dsl' | 'invalid-document' | 'unsupported-currency' | 'deadline' | 'length' | 'model-error' | 'busy'

export interface GenerationResult {
  outcome: Outcome
  systemPrompt: string
  attempts: Attempt[]
  document: DocumentJson | null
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

/**
 * Подбирает сообщение по исходу запуска и причине сбоя. Для полноценного результата возвращает
 * null, для частичного результата или черновика поясняет, что получил пользователь.
 */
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

/**
 * Очищает документ по описанию, проверяет его и возвращает значение с диагностикой и кодами
 * правок. При восстановлении отбрасывает секции с ошибками перед общей проверкой.
 */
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

const draft = documentSchema.parse({ name: DRAFT_NAME, sections: [] })

/**
 * Определяет, блокирует ли диагностика возврат сайта. Предупреждения остаются в журнале и
 * допускают выдачу документа.
 */
function hasErrors(diagnostics: Diagnostic[]): boolean {
  return diagnostics.some(({ severity }) => severity === 'error')
}

/**
 * Оценивает объём сохранённых данных по имени, контактам и полям секций. Балл нужен только для
 * выбора между уже проверенными кандидатами восстановления.
 */
function recoveryScore(document: DocumentJson): number {
  return Number(document.name !== DRAFT_NAME) + Number(Boolean(document.phone)) +
    Object.keys(document.contacts ?? {}).length + document.sections.reduce((total, section) => {
      if ('items' in section) return total + section.items.reduce((fields, item) => fields + Object.keys(item).length, 0)
      if (section.type === 'table') return total + section.rows.length
      if (section.type === 'hours') return total + section.lines.length
      return total + 1
    }, 0)
}

/**
 * Строит сайт по описанию с переданной функцией запроса и общим лимитом времени. Возвращает
 * исход, историю попыток и доступный документ для редактора.
 */
export async function generateSite({
  description, business, model, askGigaChat, deadlineMs,
  requestTimeoutMs = deadlineMs, minAttemptMs = 0, now = Date.now,
}: GenerateOptions): Promise<GenerationResult> {
  // 1. Устанавливаем срок для всего запуска. Обе полные попытки используют общий счётчик
  // точечных запросов и общий запасной результат.
  const systemPrompt = buildSystemPrompt({ business })
  const deadline = now() + deadlineMs
  const attempts: Attempt[] = []
  const contacts: Partial<Record<ContactName, string>> = {}
  let phone: string | undefined
  let best: GenerationResult['recovery']
  let bestScore = 0
  let blockRepairs = 0

  /**
   * Собирает результат с общей историей запросов, чтобы каждый исход можно было записать в
   * журнал.
   */
  const result = (outcome: Outcome, document: DocumentJson | null = null): GenerationResult =>
    ({ outcome, systemPrompt, attempts, document })

  /**
   * Выбирает лучший сохранённый документ или пустой редактируемый шаблон. При неподдерживаемой
   * валюте выдаёт шаблон, чтобы не перенести цену как рублёвую.
   */
  function fallback(failureReason: FailureReason): GenerationResult {
    const recovery = failureReason === 'unsupported-currency' ? undefined : best
    return {
      ...result(recovery ? 'recovered' : 'draft', recovery?.document.value ?? { ...draft, sections: [] }),
      failureReason, recovery,
    }
  }

  /**
   * Вычисляет допустимый тайм-аут следующего запроса. Ноль означает, что времени недостаточно
   * даже для начала попытки.
   */
  function timeForRequest() {
    const remaining = deadline - now()
    return remaining > 0 && (!attempts.length || remaining >= minAttemptMs)
      ? Math.min(requestTimeoutMs, remaining) : 0
  }

  /**
   * Выполняет один запрос с заданным тайм-аутом. Возвращает запись попытки с ответом или ошибкой
   * и измеряет задержку также при сбое.
   */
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

  /**
   * Готовит кандидата к выдаче. В полном документе восполняет пропуски контактами из прошлых
   * попыток и повторно проверяет их при очистке.
   */
  function prepare(document: DocumentJson, codes: string[], recovering: boolean) {
    if (business) document.business = business
    if (!recovering) {
      if (phone && !document.phone) {
        document.phone = phone
        codes.push('contact-preserved')
      }
      for (const [key, value] of Object.entries(contacts) as [ContactName, string][]) {
        document.contacts ??= {}
        if (document.contacts[key]) continue
        document.contacts[key] = value
        codes.push('contact-preserved')
      }
    }
    const prepared = prepareDocument(document, description, codes, recovering)
    phone = document.phone || phone
    Object.assign(contacts, document.contacts)
    return prepared
  }

  /**
   * Запоминает документ без ошибок и номер попытки, если он сохранил больше данных. При равном
   * балле остаётся более ранний результат.
   */
  function remember(document: Attempt['document'], attempt: number) {
    if (!document || hasErrors(document.diagnostics)) return
    const score = recoveryScore(document.value)
    if (score <= bestScore) return
    bestScore = score
    best = { document, attempt }
  }

  /**
   * Проверяет полный или собранный после ремонта DSL. При неудаче пробует извлечь запасной
   * документ из полей парсера и возвращает актуальные ошибки для повтора.
   */
  function evaluate(
    attempt: Attempt, source: string, finishReason?: string, codes: string[] = [],
  ) {
    const decoded = decodeModelDsl(source, description, finishReason)
    if (decoded.diagnostics.length) attempt.decodeDiagnostics = decoded.diagnostics
    if (decoded.ok && finishReason !== 'length') {
      attempt.document = prepare(decoded.document, [...new Set([...decoded.fixedCodes, ...codes])], false)
      if (!hasErrors(attempt.document.diagnostics)) {
        return { decoded, document: attempt.document, diagnostics: [], reason: 'invalid-document' as const }
      }
    }
    const recovered = recoverDocument(decoded.raw, description)
    if (recovered) remember(prepare(recovered, [], true), attempts.indexOf(attempt) + 1)
    return {
      decoded,
      diagnostics: attempt.document?.diagnostics.filter(({ severity }) => severity === 'error') ?? decoded.diagnostics,
      reason: finishReason === 'length' ? 'length' as const : decoded.ok ? 'invalid-document' as const : 'invalid-dsl' as const,
    }
  }

  let request = `Описание бизнеса:\n${description}`
  // 2. Запрашиваем полный DSL. Для занятости, отказа модели и исчерпания времени предусмотрены
  // отдельные исходы.
  for (let full = 0; full < MAX_ATTEMPTS; full++) {
    const timeout = timeForRequest()
    if (!timeout) return fallback('deadline')
    const { attempt, busy } = await ask(request, timeout)
    const reply = attempt.reply
    if (busy) return best ? fallback('busy') : result('busy')
    if (!reply) return fallback(now() >= deadline ? 'deadline' : 'model-error')
    if (reply.finishReason === 'blacklist') return result('blacklist')

    // 3. Проверяем ответ. При ошибке evaluate пробует сохранить пригодные данные для восстановления.
    const first = evaluate(attempt, reply.text, reply.finishReason)
    const fullAttempt = attempts.length
    if (first.document) return result('valid', first.document.value)
    if (!first.decoded.ok && first.decoded.unsupportedCurrency) return fallback('unsupported-currency')
    if (first.decoded.ok && reply.finishReason === 'length') return fallback('length')

    const source = first.decoded.source
    // 4. Для целого ответа с известными границами секций пробуем ремонт. Лимит общий для обеих
    // полных попыток.
    if (reply.finishReason !== 'length') {
      const repairable = inspectDsl(source)
      if (repairable) {
        const { header, invalid } = repairable
        while (blockRepairs < MAX_BLOCK_REPAIRS) {
          const repairTimeout = timeForRequest()
          if (!repairTimeout) break
          blockRepairs++
          const repair = await ask(buildBlockRepairRequest(description, header, invalid), repairTimeout)
          if (repair.busy) return best ? fallback('busy') : result('busy')
          const response = repair.attempt.reply
          if (!response) break
          if (response.finishReason === 'blacklist') return result('blacklist')
          if (response.finishReason === 'length') continue
          const replacements = parseBlockRepairs(response.text, invalid, header, description)
          if (!replacements) continue
          const merged = mergeBlockRepairs(source, invalid, replacements.map((block) => block.source))
          if (!merged) continue
          const checked = evaluate(repair.attempt, merged, 'stop', ['block-repaired'])
          if (checked.document) {
            if (replacements.some((block, index) => block.name === 'text' && invalid[index].block.name !== 'text')) {
              checked.document.fixedCodes.push('section-downgraded')
              return { ...result('recovered', checked.document.value), failureReason: first.reason }
            }
            return result('valid', checked.document.value)
          }
        }

        // 5. После неудачного ремонта сохраняем читаемое содержимое повреждённых секций как
        // текст и проверяем весь сайт.
        const downgraded = downgradeInvalidSections(source, invalid, description)
        if (downgraded) {
          const decoded = decodeModelDsl(downgraded.source, description)
          if (decoded.ok) {
            const recovered = prepare(decoded.document, [...decoded.fixedCodes, 'section-downgraded'], false)
            remember(recovered, fullAttempt)
            if (downgraded.complete && best && !hasErrors(recovered.diagnostics)) return fallback(first.reason)
          }
        }
      }
    }

    // 6. Если осталась полная попытка, передаём модели ошибки. Иначе выбираем сохранённый
    // результат.
    if (full + 1 === MAX_ATTEMPTS) return fallback(first.reason)
    request = buildRepairRequest(description, source, first.diagnostics)
  }
  return fallback('invalid-dsl')
}
