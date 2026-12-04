import { supabase } from './supabase'

export async function callTatnetFunction(
  url: string | undefined,
  body: object,
  signal?: AbortSignal,
): Promise<Response | null> {
  if (!url) return null

  let timeout: AbortSignal | undefined
  try {
    signal?.throwIfAborted()
    const { data: { session } } = await supabase.auth.getSession()
    signal?.throwIfAborted()
    if (!session) return Response.json({ error: 'Войдите в аккаунт заново' }, { status: 401 })

    timeout = AbortSignal.timeout(160_000)
    return await fetch(url, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${session.access_token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(body),
      redirect: 'error',
      signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
    })
  } catch {
    return timeout?.aborted && !signal?.aborted ? new Response(null, { status: 504 }) : null
  }
}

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
