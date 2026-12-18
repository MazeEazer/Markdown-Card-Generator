/** Преобразует результат генерации в этапы журнала и одну запись запуска для хранения в generation_runs. */

import { serializeDsl } from '../dsl.ts'
import type { GenerationResult } from './generate.ts'
import type { Diagnostic } from '../validate.ts'

// Версию повышаем при изменении обработки ответа модели. v7 убрала отдельный барьер приватности:
// смысловые ограничения и запрет приватных сведений остаются в системном промпте.
const PIPELINE_VERSION = 'mdcard-markdown-dsl-v10'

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
  // У двух кодов ниже прежняя очистка исправляла обычный случай; теперь это данные, которых
  // не хватает в ответе модели.
  'phone-format', // не 10 цифр после +7
  'rating-invalid', // оценка не из 1–5
])

/**
 * Считает ошибки и предупреждения по уровню диагностики. Нехватку данных дополнительно считает
 * по коду, поэтому этот показатель может пересекаться с первыми двумя.
 */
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

/**
 * Добавляет к списку диагностик счётчики в формате журнала. Одинаково используется для ответа
 * модели и проверенного документа.
 */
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
 * стал документом, строка autofix. Если восстановление удалось, итог относится к попытке-источнику.
 */
export function logRows(result: GenerationResult, context: LogContext) {
  // 1. Собираем общие данные запуска, чтобы связать этапы с моделью, промптом и итоговым
  // статусом.
  const common = {
    run_id: context.runId,
    user_id: context.userId,
    site_id: context.siteId,
    kind: 'generate' as const,
    mode: 'markdown' as const,
    model: context.model,
    business: context.business,
    prompt: context.prompt,
    prompt_version: context.promptVersion,
    prompt_base_version: context.promptBaseVersion,
    pipeline_version: PIPELINE_VERSION,
    params: {
      ...context.params, model_stage: 'markdown',
      ...(result.failureReason ? { failure_reason: result.failureReason } : {}),
    },
    outcome: result.outcome,
  }
  const rows = []
  // 2. Определяем попытку, давшую итог. Сохраняем запись о запуске, даже если ни одного
  // обращения к модели не состоялось.
  const attempts = result.attempts.length ? result.attempts : [{
    request: context.prompt, reachedModel: false, latencyMs: 0,
  } satisfies GenerationResult['attempts'][number]]
  const selected = attempts.findIndex(({ document }) => document?.value === result.document)
  const finalAttempt = selected < 0 ? attempts.length : selected + 1
  for (const [index, attempt] of attempts.entries()) {
    const { reply, error, latencyMs } = attempt
    const number = index + 1
    const document = number === finalAttempt && !result.document ? undefined : attempt.document
    const shared = { ...common, attempt: number, request: attempt.request, reached_model: attempt.reachedModel }
    const last = number === finalAttempt
    // 3. Записываем исходный ответ и показатели запроса, включая ошибку или обрыв по лимиту.
    // Для последнего черновика сохраняем и ошибки проверки: иначе причина отказа теряется.
    const modelDiagnostics = attempt.decodeDiagnostics?.length
      ? attempt.decodeDiagnostics
      : last && !document ? result.diagnostics ?? attempt.document?.diagnostics : undefined
    rows.push({
      ...shared,
      stage: 'model' as const,
      output: reply?.text || null,
      ...logDiagnostics(modelDiagnostics),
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
    // 4. При наличии проверенного документа добавляем этап с его DSL, диагностикой и кодами
    // исправлений.
    if (document) {
      rows.push({
        ...shared,
        stage: 'autofix' as const,
        output: serializeDsl(document.value),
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
  return rows
}

/**
 * Группирует строки этапов одного запуска в запись для хранения. Метаданные сохраняет один раз,
 * а время списания выставляет, если хотя бы один запрос дошёл до модели.
 */
export function generationRun([first, ...rest]: readonly GenerationLogRow[], createdAt = new Date().toISOString()) {
  const {
    run_id, user_id, site_id, kind, mode, model, business, prompt,
    prompt_version, prompt_base_version, pipeline_version, params, outcome,
  } = first
  const attempts = [first, ...rest].map(({
    run_id: _run, user_id: _user, site_id: _site, kind: _kind, mode: _mode, model: _model,
    business: _business, prompt: _prompt, prompt_version: _promptVersion, prompt_base_version: _baseVersion,
    pipeline_version: _pipeline, params: _params, outcome: _outcome, ...stage
  }) => stage)
  return {
    run_id, user_id, site_id, kind, mode, model, business, prompt,
    prompt_version, prompt_base_version, pipeline_version, params, outcome,
    created_at: createdAt,
    charged_at: attempts.some((attempt) => attempt.reached_model) ? createdAt : null,
    attempts,
  }
}
