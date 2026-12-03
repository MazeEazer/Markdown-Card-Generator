import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createElement } from 'react'
import { renderToString } from 'react-dom/server'
import { createServer } from 'vite'
import type { useSites } from '../src/hooks/useSites.ts'

test('сохранение сайта отправляет новое название вместе с Markdown и получает его обратно', async (t) => {
  const markdown = '---\nname: Новое название\n---\n'
  const fetch = t.mock.method(globalThis, 'fetch', async (input: string, init: RequestInit) => {
    const url = new URL(input)
    const body = JSON.parse(String(init.body))
    assert.equal(url.pathname, '/rest/v1/sites')
    assert.equal(init.method, 'PATCH')
    assert.equal(body.markdown, markdown)
    assert.equal(body.name, 'Новое название')
    assert(url.searchParams.get('select')?.split(',').includes('name'))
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
    let saveSite: ReturnType<typeof useSites>['saveSite'] | undefined
    function CaptureSave() {
      const state = useSiteState('test-user')
      saveSite = state.saveSite
      return null
    }
    renderToString(createElement(CaptureSave))
    assert(saveSite)
    assert.deepEqual(await saveSite('test-site', markdown, 'auto'), { error: null })
    assert.equal(fetch.mock.callCount(), 1)
  } finally {
    await vite.close()
  }
})
