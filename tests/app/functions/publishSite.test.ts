import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const { createClient } = vi.hoisted(() => ({ createClient: vi.fn() }))
vi.mock('jsr:@supabase/supabase-js@2', () => ({ createClient }))

const fetchTatnet = vi.fn()
const update = vi.fn()
const ownedSite = vi.fn()
const publishedSite = vi.fn()
const siteId = '12345678-0000-4000-8000-000000000000'
let handler: (request: Request) => Promise<Response>

beforeEach(async () => {
  vi.resetModules()
  vi.resetAllMocks()
  const schedule = globalThis.setTimeout
  vi.spyOn(globalThis, 'setTimeout').mockImplementation((callback, delay, ...args) =>
    schedule(callback, delay === 2000 ? 0 : delay, ...args),
  )
  vi.spyOn(console, 'error').mockImplementation(() => {})
  vi.stubGlobal('Deno', {
    env: { get: () => 'test' },
    serve: (fn: typeof handler) => { handler = fn },
  })
  vi.stubGlobal('fetch', fetchTatnet)
  ownedSite.mockResolvedValue({ data: { id: siteId }, error: null })
  publishedSite.mockResolvedValue({ data: { id: siteId }, error: null })
  const query = (maybeSingle: typeof ownedSite) => {
    const builder = {
      select: () => builder,
      eq: () => builder,
      maybeSingle,
    }
    return builder
  }
  update.mockReturnValue(query(publishedSite))
  createClient.mockReturnValue({
    auth: { getUser: async () => ({ data: { user: { id: 'owner' } }, error: null }) },
    from: () => ({ ...query(ownedSite), update }),
  })
  // Edge-окружение подменено в рантайме, исходник проверяет Deno.
  const entrypoint = '../../../supabase/functions/publish-site/index.ts'
  await import(entrypoint)
})

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

async function publish(auth = 'Bearer test') {
  const request = new Request('https://supabase.example/publish-site', {
    method: 'POST',
    headers: { Authorization: auth },
    body: JSON.stringify({ siteId, html: '<h1>Сайт</h1>' }),
  })
  return handler(request)
}

const name = `md-card-${siteId}`
const app = { id: 'app', name }
const domain = 'published.tatnet.app'

function deployment(status: string, deployState: string) {
  fetchTatnet
    .mockResolvedValueOnce(Response.json({ id: 'build' }))
    .mockImplementation(async (url: string) => Response.json({
      data: url.includes('/domains')
        ? [{ domain }]
        : [{ id: 'other', status: 'success', deploy_state: 'live' },
          { id: 'build', status, deploy_state: deployState }],
    }))
}

function existingApp(status = 'success', deployState = 'live') {
  fetchTatnet.mockResolvedValueOnce(Response.json({ data: [app] }))
  deployment(status, deployState)
}

describe('публикация на TatNet', () => {
  it('сохраняет тот же URL после первой и повторной публикации', async () => {
    fetchTatnet.mockResolvedValueOnce(Response.json({ data: [] }))
      .mockResolvedValueOnce(Response.json(app))
    deployment('success', 'live')
    const response = await publish()
    const url = `https://${domain}`
    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({ url })
    existingApp()
    const repeated = await publish()
    expect(repeated.status).toBe(200)
    expect(await repeated.json()).toEqual({ url })
    const uploads = fetchTatnet.mock.calls.filter(([url]) => url.endsWith('/deployments'))
    expect(uploads.map(([url]) => url)).toEqual([
      'https://api.min.tatnet.ru/v1/projects/test/apps/app/deployments',
      'https://api.min.tatnet.ru/v1/projects/test/apps/app/deployments',
    ])
    const archive = await new Response(new Blob([uploads[0][1].body]).stream()
      .pipeThrough(new DecompressionStream('gzip'))).arrayBuffer()
    const bytes = new Uint8Array(archive)
    expect(new TextDecoder().decode(bytes.subarray(0, 10))).toBe('index.html')
    const html = '<h1>Сайт</h1>'
    expect(new TextDecoder().decode(bytes.subarray(512, 512 + new TextEncoder().encode(html).length))).toBe(html)
    expect(update.mock.calls).toEqual([[{ public_url: url }], [{ public_url: url }]])
    expect(createClient.mock.calls[0][2].global.headers.Authorization).toBe('Bearer test')
  })

  it('не сообщает об успехе, если строка сайта исчезла до записи', async () => {
    existingApp()
    publishedSite.mockResolvedValue({ data: null, error: null })
    expect((await publish()).status).toBe(500)
  })

  it.each([['success', 'rolling', 504], ['cancelled', '', 502], ['failed', '', 502]])(
    'при %s/%s возвращает %s и не записывает URL',
    async (state, deployState, status) => {
      existingApp(state, deployState)
      expect((await publish()).status).toBe(status)
      expect(update).not.toHaveBeenCalled()
    },
  )

  it('отклоняет запрос без Bearer JWT до обращения к Apps', async () => {
    expect((await publish('')).status).toBe(401)
    expect(createClient).not.toHaveBeenCalled()
    expect(fetchTatnet).not.toHaveBeenCalled()
  })

  it('не вызывает TatNet для сайта другого пользователя', async () => {
    ownedSite.mockResolvedValue({ data: null, error: null })
    expect((await publish()).status).toBe(404)
    expect(fetchTatnet).not.toHaveBeenCalled()
  })

  it('повторно ищет приложение после гонки создания', async () => {
    fetchTatnet.mockResolvedValueOnce(Response.json({ data: [] }))
      .mockResolvedValueOnce(Response.json({}, { status: 409 }))
    existingApp()
    expect((await publish()).status).toBe(200)
  })

  it('не создаёт проект при ошибке доступа', async () => {
    fetchTatnet.mockResolvedValueOnce(Response.json({}, { status: 403 }))
    expect((await publish()).status).toBe(502)
    expect(fetchTatnet).toHaveBeenCalledTimes(1)
  })
})
