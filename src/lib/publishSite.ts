import { callTatnetFunction } from './tatnetFunctions'

export async function publishSite(html: string, siteId: string) {
  const response = await callTatnetFunction(import.meta.env.VITE_TATNET_PUBLISH_URL, { siteId, html })
  const body = await response?.json().catch(() => null)
  if (response?.ok && typeof body?.url === 'string') return { url: body.url, error: null }

  return {
    url: null,
    error: new Error(typeof body?.error === 'string'
      ? body.error
      : 'Не удалось связаться с сервером публикации. Попробуйте ещё раз'),
  }
}
