import { createClient } from 'jsr:@supabase/supabase-js@2'

const TATNET_API = 'https://api.min.tatnet.ru/v1'
const MAX_HTML_BYTES = 5 * 1024 * 1024
const POLL_ATTEMPTS = 30
const POLL_INTERVAL_MS = 2000

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
}

function json(body: unknown, status = 200): Response {
  return Response.json(body, { status, headers: corsHeaders })
}

/** Ошибка, текст которой можно показать пользователю. */
class PublicError extends Error {
  readonly status: number
  constructor(message: string, status = 400) {
    super(message)
    this.status = status
  }
}

/** Проверяет, что пользователь вошёл и сайт принадлежит ему. */
async function assertSiteOwner(authHeader: string | null, siteId: string) {
  if (!authHeader || !/^Bearer\s+\S+$/i.test(authHeader)) throw new PublicError('Войдите в аккаунт, чтобы публиковать сайты', 401)

  const supabase = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_ANON_KEY')!, {
    global: { headers: { Authorization: authHeader } },
  })

  const { data: userData, error: userError } = await supabase.auth.getUser(authHeader.replace(/^Bearer\s+/i, ''))
  if (userError || !userData.user) throw new PublicError('Сессия истекла — войдите в аккаунт заново', 401)

  const { data: site, error } = await supabase
    .from('sites')
    .select('id')
    .eq('id', siteId)
    .eq('user_id', userData.user.id)
    .maybeSingle()

  if (error) throw new Error(`Не удалось проверить сайт: ${error.message}`)
  if (!site) throw new PublicError('Сайт не найден среди ваших сайтов', 404)
  return { supabase, userId: userData.user.id }
}

// Один файл index.html в формате USTAR. Наружу передаём только gzip-архив.
async function packIndexHtml(html: Uint8Array<ArrayBuffer>): Promise<ArrayBuffer> {
  const block = 512
  const tar = new Uint8Array(block * (3 + Math.ceil(html.length / block)))
  const encoder = new TextEncoder()
  const write = (value: string, offset: number) => tar.set(encoder.encode(value), offset)
  write('index.html', 0)
  write('0000644', 100)
  write('0000000', 108)
  write('0000000', 116)
  write(html.length.toString(8).padStart(11, '0'), 124)
  write('00000000000', 136)
  write('        ', 148)
  write('0', 156)
  write('ustar', 257)
  write('00', 263)
  let checksum = 0
  for (const byte of tar.subarray(0, block)) checksum += byte
  write(checksum.toString(8).padStart(6, '0') + '\0 ', 148)
  tar.set(html, block)
  const stream = new Blob([tar]).stream().pipeThrough(new CompressionStream('gzip'))
  return new Response(stream).arrayBuffer()
}

async function deployStaticSite(html: Uint8Array<ArrayBuffer>, siteId: string): Promise<string> {
  const token = Deno.env.get('TATNET_API_KEY')
  const projectId = Deno.env.get('TATNET_PROJECT_ID')
  if (!token || !projectId) throw new Error('Не настроен TatNet Apps API')
  const apps = `/projects/${encodeURIComponent(projectId)}/apps`
  const deadline = AbortSignal.timeout(70_000)
  async function api(path: string, init?: RequestInit) {
    const response = await fetch(TATNET_API + path, {
      ...init,
      signal: deadline,
      redirect: 'error',
      headers: { Authorization: `Bearer ${token}`, ...init?.headers },
    })
    if (!response.ok) throw new PublicError('TatNet не смог опубликовать сайт', 502)
    return response.json()
  }

  const name = `md-card-${siteId.toLowerCase()}`
  async function findApp() {
    const limit = 100
    for (let offset = 0; ; offset += limit) {
      const page = await api(`${apps}?limit=${limit}&offset=${offset}`)
      const match = page.data.find((item: { name: string }) => item.name === name)
      if (match) return match
      if (page.data.length < limit) return null
    }
  }

  // Имя зависит от ID сайта, чтобы найти приложение даже после прерванной публикации.
  let app = await findApp()
  if (!app) {
    try {
      app = await api(apps, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name, source_type: 'upload', framework: 'static' }),
      })
    } catch (error) {
      // Параллельный запрос мог уже создать приложение с этим именем.
      app = await findApp()
      if (!app) throw error
    }
  }

  if (typeof app.id !== 'string' || !app.id) throw new Error('TatNet не вернул ID приложения')
  const path = `${apps}/${encodeURIComponent(app.id)}`
  const deployment = await api(`${path}/deployments`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/gzip' },
    body: await packIndexHtml(html),
  })
  if (!deployment.id) throw new Error('TatNet не вернул ID сборки')

  for (let i = 0; i < POLL_ATTEMPTS; i++) {
    await new Promise((resolve) => setTimeout(resolve, POLL_INTERVAL_MS))
    const page = await api(`${path}/builds?limit=100`)
    const build = page.data.find((item: { id: string }) => item.id === deployment.id)
    if (!build) continue
    if (build.status === 'success' && build.deploy_state === 'live') {
      const { data } = await api(`${path}/domains?limit=100`)
      const domain = data.find((item: { domain: string }) =>
        /^[a-z0-9-]+\.tatnet\.app$/i.test(item.domain),
      )?.domain
      if (!domain) throw new Error('TatNet не вернул домен приложения')
      return `https://${domain}`
    }
    if (['failed', 'canceled', 'cancelled'].includes(build.status)
      || ['failing', 'never_booted'].includes(build.deploy_state)) {
      throw new PublicError('TatNet не смог собрать сайт, попробуйте ещё раз', 502)
    }
  }
  throw new PublicError('TatNet ещё готовит сайт. Попробуйте позже', 504)
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: corsHeaders })
  if (req.method !== 'POST') return json({ error: 'Метод не поддерживается' }, 405)

  try {
    const body = await req.json().catch(() => null)
    const siteId = typeof body?.siteId === 'string' ? body.siteId : ''
    const html = typeof body?.html === 'string' ? body.html : ''

    if (!/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(siteId) || !html) throw new PublicError('Не хватает данных для публикации')
    const bytes = new TextEncoder().encode(html)
    if (bytes.length > MAX_HTML_BYTES) {
      throw new PublicError('Сайт слишком большой для публикации (больше 5 МБ). Уменьшите картинки')
    }

    const { supabase, userId } = await assertSiteOwner(req.headers.get('Authorization'), siteId)
    const url = await deployStaticSite(bytes, siteId)
    const { data: published, error } = await supabase
      .from('sites')
      .update({ public_url: url })
      .eq('id', siteId)
      .eq('user_id', userId)
      .select('id')
      .maybeSingle()
    if (error || !published) throw new Error(`Не удалось сохранить адрес сайта: ${error?.message ?? siteId}`)
    return json({ url })
  } catch (err) {
    if (err instanceof DOMException && err.name === 'TimeoutError') {
      return json({ error: 'TatNet ещё готовит сайт. Попробуйте позже' }, 504)
    }
    console.error('publish-site:', err instanceof Error ? err.name : 'UnknownError')
    if (err instanceof PublicError) return json({ error: err.message }, err.status)
    return json({ error: 'Не удалось опубликовать сайт. Попробуйте позже' }, 500)
  }
})
