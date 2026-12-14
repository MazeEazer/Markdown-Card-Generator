import { useEffect, useRef, useState } from 'react'
import { z } from 'zod'
import { partialDocumentSchema } from '../document/generation/decode'
import { parseDsl } from '../document/dsl'
import type { BusinessName } from '../document/schema/header'
import type { GenerationModel } from '../document/generation/generate'
import { callTatnetFunction } from '../lib/tatnetFunctions'

export interface GenerateRequest {
  description: string
  business?: BusinessName
  model: GenerationModel
}

const generatedSiteSchema = z.object({
  runId: z.string(),
  outcome: z.string(),
  failureReason: z.string().optional(),
  dsl: z.string().nullable(),
  message: z.string().nullable(),
  attempts: z.number(),
  partial: partialDocumentSchema.optional(),
  diagnostics: z.array(z.object({ message: z.string() })).optional(),
})
const responseSchema = generatedSiteSchema.or(z.object({ error: z.string(), code: z.string().optional() }))
export type GenerateResponse = z.infer<typeof generatedSiteSchema> & { document: ReturnType<typeof parseDsl>['document'] | null }

type GenerateStatus = 'generating' | 'queued'
type GenerateReply = { response: GenerateResponse; error: null } | { response: null; error: string }

export const GENERATION_STATUS_TEXT: Record<GenerateStatus, string> = {
  generating: 'Нейросеть составляет сайт и проверяет его. Обычно это 10–60 секунд',
  queued: 'Нейросеть занята другим запросом — вы в очереди, повторим автоматически',
}

const QUEUE_DELAY = 10_000
const QUEUE_LIMIT = 120_000
const BUSY_ERROR = 'Нейросеть всё ещё занята другими запросами. Попробуйте через несколько минут — описание сохранится в форме'
const NETWORK_ERROR = 'Не удалось связаться с сервером. Проверьте интернет и попробуйте ещё раз'

export async function requestGeneratedSite(
  request: GenerateRequest,
  signal: AbortSignal,
  onQueued: () => void,
): Promise<GenerateReply> {
  const deadline = Date.now() + QUEUE_LIMIT
  signal.throwIfAborted()
  for (;;) {
    const response = await callTatnetFunction(import.meta.env.VITE_TATNET_GENERATE_URL, request, signal)
    const parsed = responseSchema.safeParse(await response?.json().catch(() => null))
    signal.throwIfAborted()
    const body = parsed.success ? parsed.data : null
    if (response?.ok && body && 'runId' in body) {
      try {
        const document = body.dsl === null ? null : parseDsl(body.dsl).document
        return { response: { ...body, document }, error: null }
      } catch {
        return { response: null, error: 'Сервер вернул некорректный Markdown DSL.' }
      }
    }

    if (!body || !('error' in body)) {
      const error = response?.status === 504
        ? 'Нейросеть отвечала слишком долго. Попробуйте ещё раз через минуту'
        : NETWORK_ERROR
      return { response: null, error }
    }
    if (body.code !== 'busy') return { response: null, error: body.error }

    if (Date.now() + QUEUE_DELAY > deadline) break
    onQueued()
    // Отмена прерывает и HTTP-запрос, и ожидание следующего запроса.
    await new Promise<void>((resolve) => {
      const timer = setTimeout(finish, QUEUE_DELAY)
      function finish() {
        clearTimeout(timer)
        signal.removeEventListener('abort', finish)
        resolve()
      }
      signal.addEventListener('abort', finish, { once: true })
      if (signal.aborted) finish()
    })
    signal.throwIfAborted()
    if (Date.now() > deadline) break
  }
  return { response: null, error: BUSY_ERROR }
}

export function useGeneration() {
  const [status, setStatus] = useState<GenerateStatus | null>(null)
  const [elapsed, setElapsed] = useState(0)
  const controller = useRef<AbortController | null>(null)

  useEffect(() => () => controller.current?.abort(), [])

  async function generateSite(request: GenerateRequest): Promise<(GenerateReply & { waitedMs: number }) | null> {
    if (controller.current) return null
    const run = new AbortController()
    controller.current = run
    const started = Date.now()
    setElapsed(0)
    setStatus('generating')
    const timer = setInterval(() => setElapsed(Math.round((Date.now() - started) / 1000)), 1000)

    try {
      const reply = await requestGeneratedSite(request, run.signal, () => setStatus('queued'))
      if (run.signal.aborted) return null
      return { ...reply, waitedMs: Date.now() - started }
    } catch {
      if (run.signal.aborted) return null
      return {
        response: null,
        error: 'Не удалось составить сайт. Попробуйте ещё раз',
        waitedMs: Date.now() - started,
      }
    } finally {
      clearInterval(timer)
      controller.current = null
      setStatus(null)
    }
  }

  return { generateSite, status, elapsed, cancel: () => controller.current?.abort() }
}
