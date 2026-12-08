import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createElement } from 'react'
import { renderToString } from 'react-dom/server'
import { createServer } from 'vite'
import { serializeDsl } from '../src/document/dsl.ts'
import type { useSites } from '../src/hooks/useSites.ts'

test('создание и сохранение берут название сайта из DSL', async (t) => {
  const document = { name: 'Новое название', sections: [] }
  const source = serializeDsl(document)
  const fetch = t.mock.method(globalThis, 'fetch', async (input: string, init: RequestInit) => {
    const url = new URL(input)
    const body = JSON.parse(String(init.body))
    assert.equal(url.pathname, '/rest/v1/sites')
    assert.equal(body.dsl, source)
    assert(!('document' in body))
    assert.equal(body.name, 'Новое название')
    if (init.method === 'POST') {
      assert.equal(body.user_id, 'test-user')
      assert.equal(body.theme, 'auto')
      assert.deepEqual(Object.keys(body).sort(), ['dsl', 'name', 'theme', 'user_id'])
      return Response.json({ id: 'test-site', ...body })
    }
    assert.equal(init.method, 'PATCH')
    assert(url.searchParams.get('select')?.split(',').includes('name'))
    assert.equal(url.searchParams.get('user_id'), 'eq.test-user')
    return Response.json(body)
  })
  const vite = await createServer({
    define: {
      'import.meta.env.VITE_SUPABASE_URL': JSON.stringify('https://md-card.test'),
      'import.meta.env.VITE_SUPABASE_ANON_KEY': JSON.stringify('local-test'),
    },
    server: { middlewareMode: true, ws: false },
  })
  try {
    const { useSites: useSiteState } = await vite.ssrLoadModule('/src/hooks/useSites.ts') as { useSites: typeof useSites }
    let state: ReturnType<typeof useSites> | undefined
    function CaptureSave() {
      state = useSiteState('test-user')
      return null
    }
    renderToString(createElement(CaptureSave))
    assert(state)
    assert((await state.createSite('Повреждённая разметка')).error)
    assert((await state.saveSite('test-site', source + '\n:::map', 'auto')).error)
    assert.equal(fetch.mock.callCount(), 0)
    const created = await state.createSite(document)
    assert.equal(created.error, null)
    assert.equal(created.data?.name, 'Новое название')
    assert.deepEqual(await state.saveSite('test-site', source, 'auto'), { error: null })
    assert.equal(fetch.mock.callCount(), 2)
  } finally {
    await vite.close()
  }
})
