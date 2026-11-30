import { MISSING_DATA_CODES } from './codes.ts'
import { toCardData } from './cardData.ts'
import { cleanDocument } from './generation/cleanDocument.ts'
import { buildJsonRepairRequest, decodeModelJson } from './generation/decode.ts'
import { parseDocument } from './parser.ts'
import { buildSystemPrompt } from './prompt.ts'
import type { BusinessName } from './schema/frontmatter.ts'
import { oneLine, serialize } from './serialize.ts'
import type { Diagnostic } from './types.ts'
import { validateDocument } from './validate.ts'

/** Параметры генерации — в одном месте: одинаковы для всех запусков и пишутся в журнал. */
export const GENERATION_PARAMS = {
  /** Низкая — чтобы повторный запуск того же описания давал похожий результат */
  temperature: 0.2,
  /** Сайт-визитка с запасом умещается; больше — признак того, что модель «зациклилась» */
  maxTokens: 4000,
} as const

export type GenerationParams = typeof GENERATION_PARAMS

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

export interface ChatMessage {
  role: 'system' | 'user' | 'assistant'
  content: string
}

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

/** Вызов нейросети. timeoutMs — сколько осталось до общего дедлайна цикла. */
export type ChatModel = (messages: ChatMessage[], options: { timeoutMs: number }) => Promise<ModelReply>

/**
 * Запрос до нейросети не дошёл: busy — занято (429, у физлица один поток), unavailable — не получили
 * доступ (токен, сеть до отправки). Такой запуск не расходует дневной лимит.
 */
export class ModelNotReachedError extends Error {
  readonly reason: 'busy' | 'unavailable'
  constructor(message: string, reason: 'busy' | 'unavailable') {
    super(message)
    this.reason = reason
  }
}

/** Счётчики для журнала. missingData — замечания «нехватки данных» любой важности (codes.ts). */
export interface DiagnosticCounts {
  errors: number
  warnings: number
  missingData: number
}

export function countDiagnostics(diagnostics: Diagnostic[]): DiagnosticCounts {
  return {
    errors: diagnostics.filter((d) => d.severity === 'error').length,
    warnings: diagnostics.filter((d) => d.severity === 'warning').length,
    missingData: diagnostics.filter((d) => MISSING_DATA_CODES.has(d.code)).length,
  }
}

/** Документ на одном этапе проверки — одна строка журнала (stage: model или autofix). */
export interface CheckedStage {
  /** model — ответ нейросети как есть; autofix — документ после автоисправлений */
  output: string
  /** Замечания; если документа нет — почему (коды json-syntax, json-schema) */
  diagnostics: Diagnostic[]
  counts: DiagnosticCounts
}

/** Одно обращение к нейросети, в том числе неудачное. */
export interface Attempt {
  /** С 1 */
  attempt: number
  /** Запрос пользователя этой попытки: описание или просьба исправить */
  request: string
  /** false — запрос до нейросети не дошёл (занято), лимит не расходуется */
  reachedModel: boolean
  /** Почему нет ответа: ошибка сети, таймаут, занято */
  error?: string
  finishReason?: string
  tokensIn?: number
  tokensOut?: number
  tokensPrecached?: number
  responseModel?: string
  latencyMs: number
  /** Ответ и замечания до автоисправлений. Замечания относятся к JSON */
  model: CheckedStage
  /** После автоисправлений; null — документа нет (нет ответа, JSON не разобран, отказ) */
  autofix: (CheckedStage & { fixedCodes: string[] }) | null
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
  model: ChatModel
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

const stageOf = (output: string, diagnostics: Diagnostic[]): CheckedStage => ({
  output,
  diagnostics,
  counts: countDiagnostics(diagnostics),
})

/** Обработка сохранённого ответа и ответа в рабочем пайплайне идут по одному пути. */
export function processResponse(output: string, description: string, { business, checkPhrases = true }: { business?: BusinessName; checkPhrases?: boolean } = {}) {
  const decoded = decodeModelJson(output, description)
  if (!decoded.ok) return { ...decoded, model: stageOf(output, decoded.diagnostics), autofix: null }

  const { document, fixedCodes } = decoded
  if (business) document.business = business
  cleanDocument(document, description, fixedCodes, checkPhrases)
  const markdown = serialize(document)
  const ast = parseDocument(markdown)
  const restored = toCardData(ast).data
  const diagnostics = validateDocument(ast, restored)

  // Зарезервированные строки в тексте и разделители таблиц могут поменять структуру
  // даже при синтаксически правильном DSL. Такой результат не отправляем в редактор.
  const sections = document.sections.filter((section) => section.type !== 'text' || section.content.trim())
  if (!restored || sections.length !== restored.sections.length || sections.some((section, index) => {
    const actual = restored.sections[index]
    const type = section.type === 'code' ? 'code-block' : section.type === 'cards' ? 'card-grid' : section.type
    if (type !== actual.type || oneLine(section.title) !== actual.title) return true
    if (section.type === 'text') return section.content.trim() !== actual.content
    if (section.type === 'code') {
      return section.code.trim() !== actual.code?.code || (section.lang ?? '').toLowerCase() !== actual.code?.lang
    }
    if (section.type !== 'table') return false
    const { headers, rows } = section
    return JSON.stringify(headers.map(oneLine)) !== JSON.stringify(actual.table?.headers)
      || JSON.stringify(rows.map((row) => headers.map((_, i) => oneLine(row[i] ?? '')))) !== JSON.stringify(actual.table?.rows)
  })) {
    diagnostics.push({
      from: 0, to: 0, severity: 'error', code: 'dsl-roundtrip',
      message: 'Разметка меняет структуру исходного документа',
    })
  }
  return { ok: true as const, model: stageOf(output, []), autofix: { ...stageOf(markdown, diagnostics), fixedCodes } }
}

export async function generateSite({
  description,
  business,
  model,
  deadlineMs,
  requestTimeoutMs = Infinity,
  minAttemptMs = 0,
  now = Date.now,
}: GenerateOptions): Promise<GenerationResult> {
  const systemPrompt = buildSystemPrompt({ business })
  const deadline = now() + deadlineMs
  const attempts: Attempt[] = []
  let request = `Описание бизнеса:\n${description}`

  const finish = (outcome: Outcome, markdown: string | null = null): GenerationResult =>
    ({ outcome, systemPrompt, attempts, markdown })

  for (let n = 1; n <= MAX_ATTEMPTS; n++) {
    const started = now()
    const remaining = deadline - started
    if (remaining <= 0 || (n > 1 && remaining < minAttemptMs)) return finish('deadline')

    let reply: ModelReply
    try {
      reply = await model(
        [{ role: 'system', content: systemPrompt }, { role: 'user', content: request }],
        { timeoutMs: Math.min(requestTimeoutMs, remaining) },
      )
    } catch (error) {
      const notReached = error instanceof ModelNotReachedError
      attempts.push({
        attempt: n, request, reachedModel: !notReached, latencyMs: now() - started,
        error: error instanceof Error ? error.message : String(error),
        model: stageOf('', []), autofix: null,
      })
      if (notReached && error.reason === 'busy') return finish('busy')
      return finish(now() >= deadline ? 'deadline' : 'model-error')
    }

    const call = {
      attempt: n, request, reachedModel: true, latencyMs: now() - started,
      finishReason: reply.finishReason, responseModel: reply.responseModel,
      tokensIn: reply.tokensIn, tokensOut: reply.tokensOut, tokensPrecached: reply.tokensPrecached,
    }
    if (reply.finishReason === 'blacklist') {
      attempts.push({ ...call, model: stageOf(reply.text, []), autofix: null })
      return finish('blacklist')
    }

    const checked = processResponse(reply.text, description, { business })
    attempts.push({ ...call, model: checked.model, autofix: checked.autofix })

    if (!checked.ok) {
      if (checked.unsupportedCurrency) return finish('unsupported-currency')
      if (n === MAX_ATTEMPTS) return finish(reply.finishReason === 'length' ? 'length' : 'invalid-json')
      request = buildJsonRepairRequest(description, checked.source, checked.diagnostics)
      continue
    }

    if (checked.autofix.counts.errors > 0) return finish('invalid-dsl')
    return finish(reply.finishReason === 'length' ? 'length' : 'valid', checked.autofix.output)
  }

  return finish('invalid-json')
}
