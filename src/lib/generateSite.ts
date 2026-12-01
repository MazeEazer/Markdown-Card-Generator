import { callTatnetFunction } from './tatnetFunctions'
import { type GenerateReply, type GenerateRequest, type GenerateResponse, type GenerateStatus, generateWithQueue } from './generateQueue'

async function invokeGenerateSite(request: GenerateRequest, signal?: AbortSignal): Promise<GenerateReply> {
  const response = await callTatnetFunction(import.meta.env.VITE_TATNET_GENERATE_URL, request, signal)
  const body = await response?.json().catch(() => null)
  if (signal?.aborted) throw new DOMException('Генерация отменена', 'AbortError')
  if (response?.ok && body) return { data: body }
  if (typeof body?.error === 'string') return { error: body.error, code: body.code }
  if (response?.status === 504) return { error: 'Нейросеть отвечала слишком долго. Попробуйте ещё раз через минуту' }
  return { error: 'Не удалось связаться с сервером. Проверьте интернет и попробуйте ещё раз' }
}

export function generateSiteFromDescription(
  request: GenerateRequest,
  options: { onStatus?: (status: GenerateStatus) => void; signal?: AbortSignal } = {},
): Promise<GenerateResponse> {
  return generateWithQueue(request, { invoke: invokeGenerateSite, ...options })
}
