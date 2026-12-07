import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { mkdirSync, openSync, closeSync, writeSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { limitLiveFetch, preflightLive } from '../experiments/live-guard.mjs'

test('предпроверка отказывает до сети, если YAML не может читать LOG_TOKENS', async (t) => {
  t.mock.method(globalThis, 'fetch', () => assert.fail('предпроверка не должна обращаться к сети'))
  const deno = { permissions: { query: async ({ variable }: { variable: string }) =>
    ({ state: variable === 'LOG_TOKENS' ? 'denied' : 'granted' }) } }
  Object.defineProperty(globalThis, 'Deno', { value: deno, configurable: true })
  t.after(() => Reflect.deleteProperty(globalThis, 'Deno'))
  await assert.rejects(preflightLive({ checkOnly: true }), /LOG_TOKENS/)
})

test('POST ограничены до отправки, включая повторы и перезапуск транспорта', async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'mdcard-budget-'))
  t.after(async () => { Reflect.deleteProperty(globalThis, 'Deno'); await rm(directory, { recursive: true, force: true }) })
  Object.defineProperty(globalThis, 'Deno', { configurable: true, value: {
    mkdirSync, errors: { AlreadyExists: class extends Error {} },
    openSync(file: string, options: { mode: number }) {
      try {
        const fd = openSync(file, 'wx', options.mode)
        return { writeSync: (data: Uint8Array) => writeSync(fd, data), close: () => closeSync(fd) }
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'EEXIST') {
          const deno = Reflect.get(globalThis, 'Deno')
          throw new deno.errors.AlreadyExists()
        }
        throw error
      }
    },
  } })
  let sent = 0
  const fetchProvider = async (_: unknown, init: RequestInit) => {
    sent++
    assert.equal(init.redirect, 'error')
    return new Response('mock')
  }
  const route = 'https://api.giga.chat/v1/chat/completions'
  const first = limitLiveFetch({ directory, limit: 2, fetchProvider })
  await first(route, { method: 'POST' })
  const resumed = limitLiveFetch({ directory, limit: 2, fetchProvider })
  await resumed(route, { method: 'POST' })
  await assert.rejects(resumed(route, { method: 'POST' }), /жёсткий предел/)
  await assert.rejects(resumed('https://example.org/', { method: 'POST' }), /маршрут/)
  assert.equal(sent, 2)
})
