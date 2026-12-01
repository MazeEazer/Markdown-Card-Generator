// Ожидание «в очереди» при генерации сайта: у GigaChat для физлица один поток, и если нейросеть занята,
// функция generate-site отвечает code: busy. Повторяем сами, но не дольше двух минут — потом понятное сообщение.
// Без Supabase: вызов функции передаётся параметром (generateSite.ts), поэтому логика проверяется тестами.
import type { BusinessName } from '../dsl/schema/frontmatter'
import { DEFAULT_MODEL, type GenerationModel, type Outcome } from '../dsl/generate'

export interface GenerateRequest {
  description: string
  business?: BusinessName
  model: GenerationModel
}

/**
 * Запрос из диалога «Сайт с ИИ»: модель по умолчанию — Ultra (по итогам эксперимента 1).
 * Выбирать модель можно только в песочнице /playground.
 */
export function defaultGenerateRequest(description: string, business?: BusinessName): GenerateRequest {
  return { description: description.trim(), business, model: DEFAULT_MODEL }
}

/** Ответ generate-site при успешном запуске (документа может не быть — тогда есть message). */
export interface GenerateResponse {
  runId: string
  outcome: Outcome
  markdown: string | null
  message: string | null
  attempts: number
}

/** Один вызов функции: ответ или ошибка с текстом для пользователя. busy — повторить позже, limit — не повторять. */
export type GenerateReply = { data: GenerateResponse } | { error: string; code?: 'busy' | 'limit' }

/** generating — нейросеть составляет сайт; queued — нейросеть занята, ждём своей очереди */
export type GenerateStatus = 'generating' | 'queued'

export interface QueueOptions {
  invoke: (request: GenerateRequest, signal?: AbortSignal) => Promise<GenerateReply>
  onStatus?: (status: GenerateStatus) => void
  signal?: AbortSignal
  now?: () => number
  sleep?: (ms: number, signal?: AbortSignal) => Promise<void>
}

const MAX_QUEUE_WAIT_MS = 2 * 60_000
const QUEUE_RETRY_DELAY_MS = 10_000

export const BUSY_TOO_LONG = 'Нейросеть всё ещё занята другими запросами. Попробуйте через несколько минут — описание сохранится в форме'

/** Ошибка с текстом для пользователя. */
export class GenerateError extends Error {}

function abortError(): DOMException {
  return new DOMException('Генерация отменена', 'AbortError')
}

const defaultSleep = (ms: number, signal?: AbortSignal) =>
  new Promise<void>((resolve, reject) => {
    if (signal?.aborted) return reject(abortError())
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', abort)
      resolve()
    }, ms)
    function abort() {
      clearTimeout(timer)
      reject(abortError())
    }
    signal?.addEventListener('abort', abort, { once: true })
  })

/** Вызывает генерацию, при «занято» повторяет. Бросает GenerateError с понятным текстом или AbortError при отмене. */
export async function generateWithQueue(
  request: GenerateRequest,
  {
    invoke,
    onStatus,
    signal,
    now = Date.now,
    sleep = defaultSleep,
  }: QueueOptions,
): Promise<GenerateResponse> {
  const started = now()
  if (signal?.aborted) throw abortError()
  onStatus?.('generating')
  for (;;) {
    const reply = await invoke(request, signal)
    if (signal?.aborted) throw abortError()
    if ('data' in reply) return reply.data
    if (reply.code !== 'busy') throw new GenerateError(reply.error)
    // Следующий повтор не должен начаться позже, чем через maxWaitMs от первого запроса
    if (now() + QUEUE_RETRY_DELAY_MS - started > MAX_QUEUE_WAIT_MS) throw new GenerateError(BUSY_TOO_LONG)
    onStatus?.('queued')
    await sleep(QUEUE_RETRY_DELAY_MS, signal)
    if (signal?.aborted) throw abortError()
    if (now() - started > MAX_QUEUE_WAIT_MS) throw new GenerateError(BUSY_TOO_LONG)
  }
}
