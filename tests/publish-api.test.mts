import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import { test } from 'node:test'
import { gunzipSync } from 'node:zlib'

type Handler = (request: Request) => Promise<Response>

test('публикация проверяет владельца, отправляет архив и сохраняет готовую ссылку', async (t) => {
  const siteId = '11111111-1111-4111-8111-111111111111'
  const html = '<!doctype html><title>Борода</title>'
  const publicUrl = 'https://offline.tatnet.app'
  const config: Record<string, string> = {
    SUPABASE_URL: 'https://md-card.test',
    SUPABASE_ANON_KEY: 'offline-anon',
    TATNET_API_KEY: 'offline-publish',
    TATNET_PROJECT_ID: 'offline-project',
  }
  let handle: Handler | undefined
  let owner = false
  let app = false
  let builds = 'success'
  let updates = 0
  let uploads = 0
  let appCreations = 0
  let concurrentCreation = false
  Object.defineProperty(globalThis, 'Deno', {
    configurable: true,
    value: { env: { get: (name: string) => config[name] }, serve: (handler: Handler) => { handle = handler } },
  })
  const hooks = registerHooks({
    resolve(specifier, context, next) {
      return next(specifier === 'jsr:@supabase/supabase-js@2' ? '@supabase/supabase-js' : specifier, context)
    },
  })
  t.after(() => {
    hooks.deregister()
    Reflect.deleteProperty(globalThis, 'Deno')
  })
  t.mock.timers.enable({ apis: ['setTimeout'] })
  t.mock.method(globalThis, 'fetch', async (input: string, init: RequestInit) => {
    const url = new URL(input)
    const headers = new Headers(init.headers)
    if (url.hostname === 'md-card.test') {
      assert.equal(headers.get('Authorization'), 'Bearer local-user')
      if (url.pathname === '/auth/v1/user') return Response.json({ id: 'local-owner' })
      assert.equal(url.pathname, '/rest/v1/sites')
      assert.equal(url.searchParams.get('id'), `eq.${siteId}`)
      assert.equal(url.searchParams.get('user_id'), 'eq.local-owner')
      if (init.method === 'PATCH') {
        updates++
        assert.deepEqual(JSON.parse(String(init.body)), { public_url: publicUrl })
        return Response.json({ id: siteId })
      }
      return Response.json(owner ? [{ id: siteId }] : [])
    }

    assert.equal(url.hostname, 'api.min.tatnet.ru')
    assert.equal(headers.get('Authorization'), 'Bearer offline-publish')
    if (url.pathname.endsWith('/apps')) {
      if (init.method === 'POST') {
        appCreations++
        assert.equal(JSON.parse(String(init.body)).name, `md-card-${siteId}`)
        app = true
        if (concurrentCreation) return Response.json({}, { status: 409 })
        return Response.json({ id: 'app-id' })
      }
      return Response.json({ data: app ? [{ name: `md-card-${siteId}`, id: 'app-id' }] : [] })
    }
    if (url.pathname.endsWith('/deployments')) {
      uploads++
      assert.equal(headers.get('Content-Type'), 'application/gzip')
      assert(init.body instanceof ArrayBuffer)
      const archive = gunzipSync(Buffer.from(init.body))
      assert.equal(archive.subarray(0, 10).toString(), 'index.html')
      assert.equal(archive.subarray(512, 512 + Buffer.byteLength(html)).toString(), html)
      queueMicrotask(() => setImmediate(() => t.mock.timers.tick(2000)))
      return Response.json({ id: 'deployment-id' })
    }
    if (url.pathname.endsWith('/builds')) {
      return Response.json({ data: [{ id: 'deployment-id', status: builds, deploy_state: 'live' }] })
    }
    assert(url.pathname.endsWith('/domains'))
    return Response.json({ data: [{ domain: 'other.example.test' }, { domain: 'offline.tatnet.app' }] })
  })

  await import('../supabase/functions/publish-site/index.ts')
  assert(handle)
  const publish = handle
  const post = (authorized = true) => publish(new Request('https://md-card.test/publish-site', {
    method: 'POST',
    headers: authorized ? { Authorization: 'Bearer local-user' } : {},
    body: JSON.stringify({ siteId, html }),
  }))

  assert.equal((await post(false)).status, 401)
  assert.equal((await post()).status, 404)
  assert.equal(uploads, 0)
  owner = true
  concurrentCreation = true
  assert.deepEqual(await (await post()).json(), { url: publicUrl })
  assert.deepEqual(await (await post()).json(), { url: publicUrl })
  assert.equal(appCreations, 1)
  assert.equal(updates, 2)

  builds = 'failed'
  assert.equal((await post()).status, 502)
  assert.equal(updates, 2)
})
