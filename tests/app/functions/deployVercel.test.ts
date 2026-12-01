import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const { createClient } = vi.hoisted(() => ({ createClient: vi.fn() }))
vi.mock('jsr:@supabase/supabase-js@2', () => ({ createClient }))

const fetchVercel = vi.fn()
const update = vi.fn()
const ownedSite = vi.fn()
const publishedSite = vi.fn()
const siteId = '12345678-0000-4000-8000-000000000000'
let handler: (request: Request) => Promise<Response>

beforeEach(async () => {
  vi.resetModules()
  vi.resetAllMocks()
  vi.useFakeTimers()
  vi.spyOn(console, 'error').mockImplementation(() => {})
  vi.stubGlobal('Deno', {
    env: { get: () => 'test' },
    serve: (fn: typeof handler) => { handler = fn },
  })
  vi.stubGlobal('fetch', fetchVercel)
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
  const entrypoint = '../../../supabase/functions/deploy-vercel/index.ts'
  await import(entrypoint)
})

afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

async function publish() {
  const request = new Request('https://supabase.example/deploy-vercel', {
    method: 'POST',
    headers: { Authorization: 'Bearer test' },
    body: JSON.stringify({ siteId, html: '<h1>Сайт</h1>' }),
  })
  const result = handler(request)
  await vi.runAllTimersAsync()
  return result
}

function existingProject(readyState: string) {
  fetchVercel
    .mockResolvedValueOnce(Response.json({ id: 'project', name: 'md-card-12345678' }))
    .mockResolvedValueOnce(Response.json({ id: 'deployment' }))
    .mockImplementation(async () => Response.json({ readyState }))
}

describe('публикация на Vercel', () => {
  it('сохраняет тот же URL после первой и повторной публикации', async () => {
    existingProject('READY')
    const response = await publish()
    const url = 'https://md-card-12345678.vercel.app'
    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({ url })
    existingProject('READY')
    const repeated = await publish()
    expect(repeated.status).toBe(200)
    expect(await repeated.json()).toEqual({ url })
    expect(update.mock.calls).toEqual([[{ public_url: url }], [{ public_url: url }]])
    expect(createClient.mock.calls[0][2].global.headers.Authorization).toBe('Bearer test')
  })

  it('не сообщает об успехе, если строка сайта исчезла до записи', async () => {
    existingProject('READY')
    publishedSite.mockResolvedValue({ data: null, error: null })
    expect((await publish()).status).toBe(500)
  })

  it.each([['BUILDING', 504], ['CANCELED', 502], ['ERROR', 502]])(
    'при %s возвращает %s и не записывает URL',
    async (state, status) => {
      existingProject(state)
      expect((await publish()).status).toBe(status)
      expect(update).not.toHaveBeenCalled()
    },
  )

  it('не вызывает Vercel для сайта другого пользователя', async () => {
    ownedSite.mockResolvedValue({ data: null, error: null })
    expect((await publish()).status).toBe(404)
    expect(fetchVercel).not.toHaveBeenCalled()
  })

  it('создаёт проект при 404', async () => {
    fetchVercel.mockResolvedValueOnce(Response.json({}, { status: 404 }))
    existingProject('READY')
    expect((await publish()).status).toBe(200)
    expect(fetchVercel.mock.calls[1][1].method).toBe('POST')
  })

  it('не создаёт проект при ошибке доступа', async () => {
    fetchVercel.mockResolvedValueOnce(Response.json({}, { status: 403 }))
    expect((await publish()).status).toBe(500)
    expect(fetchVercel).toHaveBeenCalledTimes(1)
  })
})
