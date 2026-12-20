import assert from 'node:assert/strict'
import { readFileSync, writeFileSync, existsSync } from 'node:fs'
import { createServer } from 'vite'
import { fileURLToPath } from 'node:url'
const here = new URL('./', import.meta.url)
const read = file => readFileSync(new URL(file, here), 'utf8')
const write = (file, value) => writeFileSync(new URL(file, here), value)
const json = file => JSON.parse(read(file))
const protocol = json('protocol.json')
const vite = await createServer({ root: fileURLToPath(new URL('../..', here)), server: { middlewareMode: true, ws: false } })
try {
  const { generateSite, ModelNotReachedError } = await vite.ssrLoadModule('/src/document/generation/generate.ts')
  const { serializeDsl, parseDsl } = await vite.ssrLoadModule('/src/document/dsl.ts')
  const { checkModelDsl } = await vite.ssrLoadModule('/src/document/generation/decode.ts')
  const { verifyGeneratedHeader } = await vite.ssrLoadModule('/supabase/functions/generate-site/contactProvenance.ts')
  const { exportHtml } = await vite.ssrLoadModule('/src/lib/exportHtml.tsx')
  const { resolveTheme } = await vite.ssrLoadModule('/src/lib/themeEngine.ts')
  const { contactLinks } = await vite.ssrLoadModule('/src/document/domain/contactLinks.ts')
  const rows = []
  for (const entry of protocol.cases) for (const version of ['v16', 'v17']) {
    const dir = entry.id + '/' + version
    if (!existsSync(new URL(dir + '/result.json', here))) continue
    const saved = json(dir + '/result.json')
    const calls = existsSync(new URL(dir + '/calls.json', here)) ? json(dir + '/calls.json') : []
    let i = 0
    const replay = await generateSite({
      description: entry.description, model: protocol.model, systemPrompt: saved.systemPrompt,
      deadlineMs: protocol.deadline_ms, requestTimeoutMs: protocol.timeout_ms, minAttemptMs: protocol.min_attempt_ms,
      askGigaChat: async (_model, _prompt, request) => {
        const call = calls[i++]
        assert.equal(call?.request, request)
        if (call.reply) return call.reply
        const failure = saved.attempts[i - 1]
        if (failure?.reachedModel === false) throw new ModelNotReachedError(call.error, saved.failureReason === 'busy' ? 'busy' : 'unavailable')
        throw new Error(call.error)
      },
    })
    assert.equal(i, calls.length, dir)
    assert.equal(replay.outcome, saved.outcome, dir)
    const row = { dir, outcome: replay.outcome, selectedAttempt: replay.selectedAttempt,
      calls: calls.length, http: saved.physicalCalls, ms: saved.elapsedMs,
      tokensIn: calls.reduce((sum,c) => sum + (c.reply?.tokensIn ?? 0), 0),
      tokensOut: calls.reduce((sum,c) => sum + (c.reply?.tokensOut ?? 0), 0) }
    if (replay.outcome !== 'error') {
      assert.equal(serializeDsl(replay.document), read(dir + '/without.md'), dir)
      const checked = verifyGeneratedHeader(replay.document, entry.description)
      const filtered = checkModelDsl(serializeDsl(checked.document))
      assert(filtered.ok)
      assert.equal(serializeDsl(filtered.document), read(dir + '/with.md'), dir)
      row.removed = checked.diagnostics
      for (const [mode, document] of [['without', replay.document], ['with', filtered.document]]) {
        const dsl = serializeDsl(document)
        const parsed = parseDsl(dsl).document
        assert.equal(serializeDsl(parsed), dsl)
        const { html } = exportHtml(parsed, resolveTheme(parsed))
        write(dir + '/' + mode + '.html', html)
        const jsonLd = [...html.matchAll(/<script type="application\/ld\+json">(.*?)<\/script>/gs)].map(([, payload]) => JSON.parse(payload))
        const external = [...new Set([...html.matchAll(/(?:href|src)="((?:https?:\/\/|tel:|mailto:)[^"]+)"/g)].map(([,href]) => href.replaceAll('&amp;', '&')))]
        row[mode] = { primary: parsed.contacts?.primary, contacts: contactLinks(parsed).map(x => [x.kind,x.href]),
          headerLinks: parsed.links, external, jsonLd, sections: parsed.sections.map(s=>s.type) }
      }
    }
    rows.push(row)
  }
  write('matrix.json', JSON.stringify(rows, null, 2) + '\n')
} finally { await vite.close() }
