import { useEffect, useRef, useState } from 'react'
import { GenerateError, type GenerateRequest, type GenerateStatus } from '../lib/generateQueue'
import { generateSiteFromDescription } from '../lib/generateSite'

export const GENERATION_STATUS_TEXT: Record<GenerateStatus, string> = {
  generating: 'Нейросеть составляет сайт и проверяет его. Обычно это 10–60 секунд',
  queued: 'Нейросеть занята другим запросом — вы в очереди, повторим автоматически',
}

export function useGeneration() {
  const [status, setStatus] = useState<GenerateStatus | null>(null)
  const [elapsed, setElapsed] = useState(0)
  const controller = useRef<AbortController | null>(null)

  useEffect(() => () => controller.current?.abort(), [])

  async function generate(request: GenerateRequest) {
    if (controller.current) return null
    const run = new AbortController()
    controller.current = run
    const started = Date.now()
    setElapsed(0)
    const timer = setInterval(() => setElapsed(Math.round((Date.now() - started) / 1000)), 1000)

    try {
      const response = await generateSiteFromDescription(request, { signal: run.signal, onStatus: setStatus })
      if (run.signal.aborted) return null
      return { response, error: null, waitedMs: Date.now() - started }
    } catch (error) {
      if (run.signal.aborted) return null
      return {
        response: null,
        error: error instanceof GenerateError ? error.message : 'Не удалось составить сайт. Попробуйте ещё раз',
        waitedMs: Date.now() - started,
      }
    } finally {
      clearInterval(timer)
      controller.current = null
      setStatus(null)
    }
  }

  return { generate, status, elapsed, cancel: () => controller.current?.abort() }
}
