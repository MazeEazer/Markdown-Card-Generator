import type { GenerationResult } from './generate.ts'
import type { Diagnostic } from '../validate.ts'

// Версию повышаем при изменении обработки ответа модели.
export const PIPELINE_VERSION = 'mdcard-json-direct-v3.6'

const MISSING_DATA_CODES: ReadonlySet<string> = new Set([
  'no-contacts', // нет ни телефона, ни мессенджера
  'address-without-city', // адрес без города
  'map-no-address', // карта без адреса
  'contacts-block-empty', // в «Контактах» нечего показать
  'hours-empty', // блок часов без строк
  'missing-item-field', // у отзыва нет автора, у услуги — названия…
  'telegram-username', // имя в Telegram не подходит — нужно настоящее
  'max-not-link', // в MAX нужна ссылка на профиль
  'whatsapp-not-phone', // в WhatsApp нужен номер телефона
  // У трёх кодов ниже обычный случай чинит автоисправление; остаётся только то, что без данных не исправить
  'phone-format', // не 10 цифр после +7
  'price-not-number', // цена словами — числа в описании нет
  'rating-invalid', // оценка не из 1–5
])

export function countDiagnostics(diagnostics: Diagnostic[]): { errors: number; warnings: number; missingData: number } {
  let errors = 0
  let warnings = 0
  let missingData = 0
  for (const { severity, code } of diagnostics) {
    if (severity === 'error') errors++
    else warnings++
    if (MISSING_DATA_CODES.has(code)) missingData++
  }
  return { errors, warnings, missingData }
}

function logDiagnostics(diagnostics: Diagnostic[] = []) {
  const { errors, warnings, missingData } = countDiagnostics(diagnostics)
  return { diagnostics, errors_count: errors, warnings_count: warnings, missing_data_count: missingData }
}

/** Данные запуска, общие для всех строк журнала. */
export interface LogContext {
  runId: string
  userId: string
  siteId: string | null
  model: string
  business: string | null
  /** Описание пользователя */
  prompt: string
  /** Первые 12 знаков SHA-256 системного промпта (result.systemPrompt) */
  promptVersion: string
  /** То же для промпта без ниши (buildSystemPrompt()) — общая версия для сравнения запусков */
  promptBaseVersion: string
  /** Что реально ушло в нейросеть */
  params: Record<string, unknown>
}

export type GenerationLogRow = ReturnType<typeof logRows>[number]

/**
 * Результат запуска → строки журнала: на каждое обращение к нейросети строка model и, если ответ
 * стал документом, строка autofix. Резервный Markdown записывается отдельно в итоговую строку fallback.
 */
export function logRows(result: GenerationResult, context: LogContext) {
  const common = {
    run_id: context.runId,
    user_id: context.userId,
    site_id: context.siteId,
    kind: 'generate' as const,
    mode: 'json' as const,
    model: context.model,
    business: context.business,
    prompt: context.prompt,
    prompt_version: context.promptVersion,
    prompt_base_version: context.promptBaseVersion,
    pipeline_version: PIPELINE_VERSION,
    params: {
      ...context.params, model_stage: 'json',
      ...(result.failureReason ? { failure_reason: result.failureReason } : {}),
    },
    outcome: result.outcome,
  }
  const rows = []
  const { attempts } = result
  for (const [index, attempt] of attempts.entries()) {
    const { reply, document, error, latencyMs } = attempt
    const shared = { ...common, attempt: index + 1, request: attempt.request, reached_model: attempt.reachedModel }
    const last = !result.failureReason && index === attempts.length - 1
    rows.push({
      ...shared,
      stage: 'model' as const,
      output: reply?.text || null,
      ...logDiagnostics(attempt.jsonDiagnostics),
      fixed_codes: [],
      finish_reason: reply?.finishReason ?? null,
      error: error ?? null,
      tokens_in: reply?.tokensIn ?? null,
      tokens_out: reply?.tokensOut ?? null,
      precached_prompt_tokens: reply?.tokensPrecached ?? null,
      response_model: reply?.responseModel ?? null,
      latency_ms: latencyMs,
      is_final: !document && last,
    })
    if (document) {
      rows.push({
        ...shared,
        stage: 'autofix' as const,
        output: document.markdown,
        ...logDiagnostics(document.diagnostics),
        fixed_codes: document.fixedCodes,
        finish_reason: null,
        error: null,
        tokens_in: null,
        tokens_out: null,
        precached_prompt_tokens: null,
        response_model: null,
        latency_ms: null,
        is_final: last,
      })
    }
  }
  if (result.failureReason) {
    const attempt = result.recovery?.attempt ?? Math.max(1, attempts.length)
    const document = result.recovery?.document
    rows.push({
      ...common,
      attempt,
      request: attempts[attempt - 1]?.request ?? context.prompt,
      reached_model: false,
      stage: 'fallback' as const,
      output: result.markdown,
      ...logDiagnostics(document?.diagnostics),
      fixed_codes: document?.fixedCodes ?? [],
      finish_reason: null,
      error: null,
      tokens_in: null,
      tokens_out: null,
      precached_prompt_tokens: null,
      response_model: null,
      latency_ms: null,
      is_final: true,
    })
  }
  return rows
}
