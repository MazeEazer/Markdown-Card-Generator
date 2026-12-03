import type { CheckedStage, GenerationResult, Outcome } from './generate.ts'
import type { Diagnostic } from '../validate.ts'

// Меняем при изменении обработки ответа. Исторические версии имеют вид 12 знаков SHA-256.
export const PIPELINE_VERSION = 'mdcard-json-direct-v3.3'

/** Данные запуска, общие для всех строк журнала. */
export interface LogContext {
  runId: string
  userId: string
  siteId: string | null
  kind: 'generate' | 'fix'
  model: string
  business: string | null
  /** Описание пользователя */
  prompt: string
  /** Первые 12 знаков SHA-256 системного промпта (result.systemPrompt) */
  promptVersion: string
  /** То же для промпта без ниши (buildSystemPrompt()) — общая версия для сравнения запусков */
  promptBaseVersion: string
  /** Явная версия обработки ответа для сопоставления запусков. */
  pipelineVersion: string
  /** Что реально ушло в нейросеть */
  params: Record<string, unknown>
}

/** Строка таблицы generation_logs (миграции 20261019120000_generation_logs.sql, 20261020120000_generation_versions.sql, 20261021120000_generation_response_model.sql). */
export interface GenerationLogRow {
  run_id: string
  user_id: string
  site_id: string | null
  kind: 'generate' | 'fix'
  mode: 'json'
  model: string
  business: string | null
  prompt: string
  prompt_version: string
  prompt_base_version: string
  pipeline_version: string
  attempt: number
  stage: 'model' | 'autofix'
  request: string
  reached_model: boolean
  output: string | null
  diagnostics: Diagnostic[]
  errors_count: number
  warnings_count: number
  missing_data_count: number
  fixed_codes: string[]
  finish_reason: string | null
  error: string | null
  params: Record<string, unknown>
  tokens_in: number | null
  tokens_out: number | null
  precached_prompt_tokens: number | null
  response_model: string | null
  latency_ms: number | null
  outcome: Outcome
  is_final: boolean
}

/**
 * Результат запуска → строки журнала: на каждое обращение к нейросети строка model и, если ответ
 * стал документом, строка autofix. Ровно одна строка is_final: последняя строка запуска. Иначе неудачные запуски выпали бы из выборки эксперимента.
 */
export function logRows(result: GenerationResult, context: LogContext): GenerationLogRow[] {
  const last = result.attempts.at(-1)
  const common = {
    run_id: context.runId,
    user_id: context.userId,
    site_id: context.siteId,
    kind: context.kind,
    mode: 'json' as const,
    model: context.model,
    business: context.business,
    prompt: context.prompt,
    prompt_version: context.promptVersion,
    prompt_base_version: context.promptBaseVersion,
    pipeline_version: context.pipelineVersion,
    params: { ...context.params, model_stage: 'json' },
    outcome: result.outcome,
  }
  return result.attempts.flatMap((a) => {
    const shared = { ...common, attempt: a.attempt, request: a.request, reached_model: a.reachedModel }
    const counts = (stage: CheckedStage) => ({
      diagnostics: stage.diagnostics,
      errors_count: stage.counts.errors,
      warnings_count: stage.counts.warnings,
      missing_data_count: stage.counts.missingData,
    })
    const rows: GenerationLogRow[] = [{
      ...shared,
      stage: 'model',
      output: a.model.output || null,
      ...counts(a.model),
      fixed_codes: [],
      finish_reason: a.finishReason ?? null,
      error: a.error ?? null,
      // Токены и время — только у строки model: обращение к нейросети одно
      tokens_in: a.tokensIn ?? null,
      tokens_out: a.tokensOut ?? null,
      precached_prompt_tokens: a.tokensPrecached ?? null,
      response_model: a.responseModel ?? null,
      latency_ms: a.latencyMs,
      is_final: !a.autofix && a === last,
    }]
    if (a.autofix) {
      rows.push({
        ...shared,
        stage: 'autofix',
        output: a.autofix.output,
        ...counts(a.autofix),
        fixed_codes: a.autofix.fixedCodes,
        finish_reason: null,
        error: null,
        tokens_in: null,
        tokens_out: null,
        precached_prompt_tokens: null,
        response_model: null,
        latency_ms: null,
        is_final: a === last,
      })
    }
    return rows
  })
}
