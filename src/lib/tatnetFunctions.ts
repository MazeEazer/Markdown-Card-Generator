import { supabase } from './supabase'

export async function callTatnetFunction(
  url: string | undefined,
  body: object,
  signal?: AbortSignal,
): Promise<Response | null> {
  if (!url) return null

  try {
    const { data: { session } } = await supabase.auth.getSession()
    if (!session) return Response.json({ error: 'Войдите в аккаунт заново' }, { status: 401 })

    const timeout = AbortSignal.timeout(160_000)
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
    return null
  }
}
