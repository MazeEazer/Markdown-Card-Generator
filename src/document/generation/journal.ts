/** Преобразует результат генерации в этапы журнала и одну запись запуска для хранения в generation_runs. */

import { serializeDsl } from '../dsl.ts'
import type { GenerationResult } from './generate.ts'
import type { Diagnostic } from '../validate.ts'

const PIPELINE_VERSION = 'mdcard-markdown-dsl-final'

const MISSING_DATA_CODES: ReadonlySet<string> = new Set([
  'no-contacts', 'address-without-city', 'map-no-address', 'contacts-block-empty',
  'hours-empty', 'missing-item-field', 'telegram-username', 'max-not-link',
  'whatsapp-not-phone', 'phone-format', 'rating-invalid',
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

function logDiagnostics(diagnostics: Diagnostic[] = []) {
  const { errors, warnings, missingData } = countDiagnostics(diagnostics)
  return { diagnostics, errors_count: errors, warnings_count: warnings, missing_data_count: missingData }
}

/** Данные запуска, общие для всех строк журнала. */
interface LogContext {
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

export function buildGenerationRun(result: GenerationResult, context: LogContext) {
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
  const stages = []
  // Записываем запуск даже при отказе до обращения к модели.
  const attempts = result.attempts.length ? result.attempts : [{
    request: context.prompt, reachedModel: false, latencyMs: 0,
  } satisfies GenerationResult['attempts'][number]]
  // Итог может принадлежать более ранней восстановленной попытке.
  const selected = attempts.findIndex(({ document }) => document?.value === result.document)
  const finalAttempt = selected < 0 ? attempts.length : selected + 1
  for (const [index, attempt] of attempts.entries()) {
    const { reply, error, latencyMs } = attempt
    const number = index + 1
    const document = number === finalAttempt && !result.document ? undefined : attempt.document
    const shared = { attempt: number, request: attempt.request, reached_model: attempt.reachedModel }
    const last = number === finalAttempt
    // Для последнего черновика сохраняем и ошибки проверки: иначе причина отказа теряется.
    const modelDiagnostics = attempt.decodeDiagnostics?.length
      ? attempt.decodeDiagnostics
      : last && !document ? result.diagnostics ?? attempt.document?.diagnostics : undefined
    stages.push({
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
    if (document) {
      stages.push({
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
  return { ...common, attempts: stages }
}

export type GenerationRun = ReturnType<typeof buildGenerationRun>

export function stampGenerationRun({ attempts, ...run }: GenerationRun, createdAt = new Date().toISOString()) {
  return {
    ...run,
    created_at: createdAt,
    charged_at: attempts.some(({ reached_model }) => reached_model) ? createdAt : null,
    attempts,
  }
}
