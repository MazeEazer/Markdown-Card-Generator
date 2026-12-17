import assert from 'node:assert/strict'
import { join } from 'node:path'

const [directory] = Deno.args
const manifest = JSON.parse(await Deno.readTextFile(join(directory, 'manifest.json')))
const first = { yaml: 0, markdown: 0 }

Deno.env.set('GIGACHAT_AUTH_KEY', 'offline-fixture')
globalThis.fetch = async (input, init) => {
  const url = new URL(input instanceof Request ? input.url : input)
  if (url.pathname === '/api/v2/oauth') {
    return Response.json({ access_token: 'offline-fixture', expires_at: Date.now() + 180_000 })
  }
  const { model, temperature, max_tokens, messages } = JSON.parse(String(init?.body))
  assert.equal(model, 'GigaChat-3-Ultra')
  assert.equal(temperature, 0.2)
  assert.equal(max_tokens, 4000)
  const variant = messages[0].content === manifest.prompts.yaml ? 'yaml' : 'markdown'
  assert.equal(messages[0].content, manifest.prompts[variant])
  const header = variant === 'yaml' ? 'name: Проверка' : '# Проверка'
  const review = variant === 'yaml' ? 'title: Отзывы\nitems:\n  - author: Анна\n    text: Спасибо.' : '::review{author="Анна"}\n> Спасибо.'
  const opening = variant === 'yaml' ? ':::reviews' : ':::reviews[Отзывы]'
  const dsl = ':::header\n' + header + '\n:::\n\n' + opening + '\n' + review + '\n:::'
  const malformed = !messages[1].content.includes('Твой ответ:') && ++first[variant] <= 6
  return Response.json({
    choices: [{ message: { content: malformed ? dsl + '\n:::' : dsl }, finish_reason: 'stop' }],
  })
}

await import('./compare-markdown-dsl-live.ts')

const counts = { oauth: 0, first: { yaml: 0, markdown: 0 }, technical: { yaml: 0, markdown: 0 } }
for (const line of (await Deno.readTextFile(join(directory, 'http.ndjson'))).trim().split('\n')) {
  const { variant, phase } = JSON.parse(line) as { variant: 'yaml' | 'markdown'; phase: 'oauth' | 'first' | 'technical' }
  if (phase === 'oauth') counts.oauth++
  else counts[phase][variant]++
}
assert.deepEqual(counts, { oauth: 1, first: { yaml: 12, markdown: 12 }, technical: { yaml: 5, markdown: 5 } })
assert.equal(Array.from(Deno.readDirSync(directory)).filter(({ name }) => /^\d{2}-(yaml|markdown)\.json$/.test(name)).length, 24)
console.log('Проверено: 24 записи, 35 подменённых HTTP-отправок, равные резервы, сеть закрыта.')
