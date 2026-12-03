import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createHandler, type Deps } from '../supabase/functions/generate-site/handler.ts'
import { DEFAULT_MODEL } from '../src/dsl/generation/generate.ts'
import { parseMarkdown } from '../src/dsl/parser.ts'

test('generate-site возвращает ответ для редактора и записи для журнала Supabase', async () => {
  const description = 'Барбершоп Борода. Стрижка 1500 руб.'
  const runId = '11111111-1111-4111-8111-111111111111'
  const logs: Parameters<Deps['insertLogs']>[0] = []
  const handle = createHandler({
    getUserId: async (authorization) => authorization === 'Bearer local-test' ? runId : null,
    siteBelongsToUser: async () => false,
    countRuns: async () => 0,
    insertLogs: async (rows) => { logs.push(...rows) },
    model: (name) => {
      assert.equal(name, DEFAULT_MODEL)
      return async () => ({ text: JSON.stringify({
        name: 'Борода',
        sections: [{ type: 'services', title: 'Услуги', items: [{ title: 'Стрижка', price: '1500' }] }],
      }) })
    },
    params: {},
    dailyLimit: 20,
    unlimitedUsers: new Set(),
    now: () => 1000,
    randomUUID: () => runId,
  })
  const post = (body: object, bearer: string) => handle(new Request('https://example.invalid/generate-site', {
    method: 'POST',
    headers: { Authorization: `Bearer ${bearer}`, 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  }))

  assert.equal((await post({ description }, 'invalid')).status, 401)
  assert.equal((await post({ description, siteId: runId }, 'local-test')).status, 404)
  const response = await post({ description, model: DEFAULT_MODEL }, 'local-test')
  assert.equal(response.status, 200)
  const reply = await response.json()
  assert.deepEqual(reply, { runId, outcome: 'valid', markdown: reply.markdown, message: null, attempts: 1 })
  assert.deepEqual(parseMarkdown(reply.markdown).sections, [
    { type: 'services', title: 'Услуги', items: [{ title: 'Стрижка', price: '1500' }] },
  ])
  assert.equal(logs.length, 2)
  assert.equal(logs.filter(({ is_final }) => is_final).length, 1)
  assert(logs.every((row) => row.run_id === runId && Array.isArray(row.diagnostics)))
})
