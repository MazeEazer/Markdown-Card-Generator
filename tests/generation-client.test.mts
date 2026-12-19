import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createElement } from 'react'
import { renderToString } from 'react-dom/server'
import { createServer } from 'vite'
import type { requestGeneratedSite, useGeneration } from '../src/hooks/useGeneration.ts'
import type { supabase } from '../src/lib/supabase.ts'

test('две формы используют один запрос, HTTP-очередь и отмену', async (t) => {
  const vite = await createServer({
    define: {
      'import.meta.env.VITE_SUPABASE_URL': JSON.stringify('https://md-card.test'),
      'import.meta.env.VITE_SUPABASE_ANON_KEY': JSON.stringify('local-test'),
      'import.meta.env.VITE_TATNET_GENERATE_URL': JSON.stringify('https://md-card.test/generate-site'),
    },
    server: { middlewareMode: true, ws: false },
  })
  try {
    const { requestGeneratedSite: request, useGeneration: useGenerationState } = await vite.ssrLoadModule('/src/hooks/useGeneration.ts') as {
      requestGeneratedSite: typeof requestGeneratedSite; useGeneration: typeof useGeneration
    }
    const { supabase: client } = await vite.ssrLoadModule('/src/lib/supabase.ts') as { supabase: typeof supabase }
    t.mock.method(client.auth, 'getSession', async () => ({ data: { session: { access_token: 'local-token' } }, error: null }))
    const input = { description: 'Барбершоп Борода в Самаре', model: 'GigaChat-3-Ultra' } as const
    const reply = { runId: 'offline', outcome: 'success', dsl: ':::header\n# Борода\n:::\n', message: null, attempts: 1 }

    await t.test('busy повторяет HTTP после паузы, limit завершает запрос сразу', async (t) => {
      t.mock.timers.enable({ apis: ['Date', 'setTimeout'] })
      const fetch = t.mock.method(globalThis, 'fetch', async (_url: string, init: RequestInit) => {
        assert.equal(new Headers(init.headers).get('Authorization'), 'Bearer local-token')
        assert.deepEqual(JSON.parse(String(init.body)), input)
        if (fetch.mock.callCount() === 0) return Response.json({ error: 'Занято', code: 'busy' }, { status: 503 })
        if (fetch.mock.callCount() === 1) return Response.json(reply)
        return Response.json({ error: 'Лимит', code: 'limit' }, { status: 429 })
      })
      const queued = Promise.withResolvers<void>()
      const result = request(input, new AbortController().signal, queued.resolve)
      await queued.promise
      assert.equal(fetch.mock.callCount(), 1)
      t.mock.timers.tick(10_000)
      assert.deepEqual(await result, { response: { ...reply, document: { name: 'Борода', sections: [] } }, error: null })
      assert.deepEqual(await request(input, new AbortController().signal, assert.fail), { response: null, error: 'Лимит' })
      assert.equal(fetch.mock.callCount(), 3)
    })

    await t.test('очередь завершается через две минуты', async (t) => {
      t.mock.timers.enable({ apis: ['Date', 'setTimeout'] })
      const queued = Promise.withResolvers<void>()
      const fetch = t.mock.method(globalThis, 'fetch', async () => Response.json({ error: 'Занято', code: 'busy' }, { status: 503 }))
      const result = request(input, new AbortController().signal, queued.resolve)
      await queued.promise
      t.mock.timers.tick(120_001)
      const response = await result
      assert.equal(response.response, null)
      assert.match(response.error ?? '', /всё ещё занята/)
      assert.equal(fetch.mock.callCount(), 1)
    })

    await t.test('отмена в очереди исключает повтор', async (t) => {
      const queued = Promise.withResolvers<void>()
      const fetch = t.mock.method(globalThis, 'fetch', async () => Response.json({ error: 'Занято', code: 'busy' }, { status: 503 }))
      const controller = new AbortController()
      const result = request(input, controller.signal, queued.resolve)
      await queued.promise
      controller.abort()
      await assert.rejects(result, { name: 'AbortError' })
      assert.equal(fetch.mock.callCount(), 1)
    })

    await t.test('запрос можно отменить, повторное нажатие игнорируется', async (t) => {
      let state: ReturnType<typeof useGeneration> | undefined
      function CaptureGeneration() {
        state = useGenerationState()
        return null
      }
      renderToString(createElement(CaptureGeneration))
      assert(state)
      const started = Promise.withResolvers<void>()
      const fetch = t.mock.method(globalThis, 'fetch', (_url: string, init: RequestInit) => new Promise((_resolve, reject) => {
        init.signal?.addEventListener('abort', () => reject(init.signal?.reason), { once: true })
        started.resolve()
      }))
      const result = state.generateSite(input)
      await started.promise
      assert.equal(await state.generateSite(input), null)
      state.cancel()
      assert.equal(await result, null)
      assert.equal(fetch.mock.callCount(), 1)
    })

    await t.test('транспортный таймаут сообщает о долгом ответе', async (t) => {
      const timeout = new AbortController()
      t.mock.method(AbortSignal, 'timeout', (ms: number) => {
        assert.equal(ms, 160_000)
        return timeout.signal
      })
      t.mock.method(globalThis, 'fetch', async (_url: string, init: RequestInit) => {
        timeout.abort(new DOMException('Timeout', 'TimeoutError'))
        init.signal?.throwIfAborted()
        throw new Error('В запрос не передали таймаут')
      })
      const result = await request(input, new AbortController().signal, assert.fail)
      assert.equal(result.response, null)
      assert.match(result.error ?? '', /слишком долго/)
    })
  } finally {
    await vite.close()
  }
})
