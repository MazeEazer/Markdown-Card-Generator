// Целевая серия v15. Отметка отправки запрещает повтор каждого запроса.
import { createServer } from 'vite'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const here = fileURLToPath(new URL('.', import.meta.url))
const root = resolve(here, '../..')
const origin = process.env.STAND_ORIGIN ?? 'http://localhost:5174'
const protocol = JSON.parse(readFileSync(join(here, 'protocol.json'), 'utf8'))
const sha = (text) => createHash('sha256').update(text).digest('hex')
const write = (path, text) => writeFileSync(path, text)
const json = (path, value) => write(path, JSON.stringify(value, null, 2) + '\n')
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

const vite = await createServer({
  root, logLevel: 'error', appType: 'custom',
  server: { middlewareMode: true, hmr: false, watch: null },
})
const load = (path) => vite.ssrLoadModule(path)
const { buildSystemPrompt } = await load('/src/document/generation/prompt.ts')
const { parseDsl, serializeDsl } = await load('/src/document/dsl.ts')
const { documentSchema } = await load('/src/document/schema/document.ts')
const { validateDocument } = await load('/src/document/validate.ts')
const { checkModelDsl } = await load('/src/document/generation/decode.ts')
const { generateSite, GENERATION_PARAMS } = await load('/src/document/generation/generate.ts')
const { resolveTheme } = await load('/src/lib/themeEngine.ts')
const { exportHtml } = await load('/src/lib/exportHtml.tsx')
const { documentToMarkdown } = await load('/src/lib/documentMarkdown.ts')
const { headTags } = await load('/src/lib/structuredData.ts')

const systemPrompt = buildSystemPrompt({})
const systemPromptSha = sha(systemPrompt)
if (systemPromptSha !== protocol.prompts.v15.sha256) throw new Error('Промпт не совпадает с протоколом')
for (const entry of protocol.cases) {
  if (sha(readFileSync(join(here, entry.id, 'description.md'), 'utf8')) !== entry.sha256) {
    throw new Error(`Изменён вход ${entry.id}`)
  }
}
console.log(`origin=${origin} promptSha=${systemPromptSha} promptChars=${systemPrompt.length}`)

async function journal(runId) {
  const res = await fetch(`${origin}/rest/v1/generation_runs?run_id=eq.${runId}`, {
    signal: AbortSignal.timeout(15_000),
  })
  if (!res.ok) throw new Error(`Журнал: HTTP ${res.status}`)
  const row = await res.json()
  if (!row) return null
  const { user_id: _userId, ...rest } = row
  return rest
}

const isBlockRepair = (request) => request.includes('Исправь только перечисленные блоки Markdown DSL')

for (const { id: scenario } of protocol.cases) {
  try {
    const dir = join(here, scenario)
    if (existsSync(join(dir, 'live.json'))) {
      console.log(`${scenario}: уже записан, пропуск (повторные запросы запрещены)`)
      continue
    }
    mkdirSync(dir, { recursive: true })
    const descriptionPath = join(dir, 'description.md')
    const description = readFileSync(descriptionPath, 'utf8')
    if (description.length < 10 || description.length > 3000) throw new Error(`${scenario}: длина ${description.length}`)
    console.log(`${scenario}: отправка (${description.length} симв.)`)
    writeFileSync(join(dir, 'dispatch.json'), JSON.stringify({ at: new Date().toISOString(), inputSha256: sha(description), systemPromptSha }, null, 2), { flag: 'wx' })
    const started = Date.now()
    const res = await fetch(`${origin}/local/generate`, {
      method: 'POST', signal: AbortSignal.timeout(190_000),
      headers: { Authorization: 'Bearer offline-access', 'Content-Type': 'application/json' },
      body: JSON.stringify({ description, model: 'GigaChat-3-Ultra' }),
    })
    const wallMs = Date.now() - started
    const body = await res.json()
    const live = {
      httpStatus: res.status, wallMs, runId: body.runId ?? null,
      outcome: body.outcome ?? 'error', message: body.message ?? body.error ?? null,
      failureReason: body.failureReason ?? null, code: body.code ?? null,
      responseAttempts: body.attempts ?? null,
      diagnostics: body.diagnostics ?? null,
    }
    json(join(dir, 'response.json'), body)
    json(join(dir, 'live.json'), live)
    if (!body.runId) {
      console.log(`${scenario}: НЕТ runId`, live)
      await sleep(2000)
      continue
    }

    const row = await journal(body.runId)
    if (!row) throw new Error(`${scenario}: журнал не найден`)
    json(join(dir, 'journal.json'), row)
    write(join(dir, 'system-prompt.md'), systemPrompt)

    const modelAttempts = row.attempts.filter((a) => a.stage === 'model')
    const autofixStages = row.attempts.filter((a) => a.stage === 'autofix')
    for (const attempt of modelAttempts) {
      write(join(dir, `request-${attempt.attempt}.md`), attempt.request)
      if (typeof attempt.output === 'string') write(join(dir, `reply-${attempt.attempt}.md`), attempt.output)
    }
    // Полный протокол попыток: запросы, сырые ответы, finishReason, диагностики, токены, время.
    json(join(dir, 'attempts.json'), {
      modelAttempts: modelAttempts.map((a) => ({
        attempt: a.attempt, reached_model: a.reached_model, finish_reason: a.finish_reason,
        response_model: a.response_model, tokens_in: a.tokens_in, tokens_out: a.tokens_out,
        precached_prompt_tokens: a.precached_prompt_tokens, latency_ms: a.latency_ms,
        diagnostics: a.diagnostics ?? [], fixed_codes: a.fixed_codes ?? [], error: a.error ?? null,
        is_block_repair: isBlockRepair(a.request),
      })),
      autofixStages: autofixStages.map((a) => ({
        attempt: a.attempt, fixed_codes: a.fixed_codes ?? [], diagnostics: a.diagnostics ?? [],
        errors_count: a.errors_count, warnings_count: a.warnings_count,
      })),
      selected_attempt: row.params?.selected_attempt ?? null,
      failure_reason: row.params?.failure_reason ?? null,
    })

    const dsl = typeof body.dsl === 'string' ? body.dsl : null
    const parsed = dsl ? parseDsl(dsl) : null
    const document = parsed?.document ?? null
    if (dsl) write(join(dir, 'final.md'), dsl)
    if (document) json(join(dir, 'document.json'), document)

    let parsedOk = false, schemaOk = false, validation = []
    let roundTrip = false
    if (document) {
      parsedOk = true
      schemaOk = documentSchema.safeParse(document).success
      validation = validateDocument(document)
      const again = serializeDsl(document)
      roundTrip = again === dsl && JSON.stringify(parseDsl(again).document) === JSON.stringify(document)
    }
    json(join(dir, 'diagnostics.json'), {
      responseDiagnostics: body.diagnostics ?? null,
      finalDocumentDiagnostics: validation,
      finalErrors: validation.filter((d) => d.severity === 'error').length,
      finalWarnings: validation.filter((d) => d.severity === 'warning').length,
    })

    const first = modelAttempts[0]
    const firstCheck = first?.output != null ? checkModelDsl(first.output) : null
    const replyAttempts = modelAttempts.map((a) => ({
      text: a.output ?? '',
      finishReason: a.finish_reason ?? undefined,
      tokensIn: a.tokens_in ?? undefined,
      tokensOut: a.tokens_out ?? undefined,
      tokensPrecached: a.precached_prompt_tokens ?? undefined,
      responseModel: a.response_model ?? undefined,
    }))

    // Офлайн-воспроизведение штатным generateSite по записанным ответам.
    const queue = [...replyAttempts]
    const replay = await generateSite({
      description: description.trim(), business: null, model: 'GigaChat-3-Ultra', systemPrompt,
      deadlineMs: 600_000, requestTimeoutMs: 600_000, minAttemptMs: 0,
      askGigaChat: async () => {
        const next = queue.shift()
        if (!next) throw new Error('Недостаточно записанных ответов для повтора')
        return next
      },
    })
    const replayRequests = replay.attempts.map((a) => a.request)
    const replayDsl = replay.outcome === 'error' ? null : serializeDsl(replay.document)
    const offlineReplay = {
      outcome: replay.outcome,
      matchedOutcome: replay.outcome === body.outcome,
      matchedDocument: Boolean(replay.document && document && JSON.stringify(replay.document) === JSON.stringify(document)),
      matchedDsl: (replayDsl ?? null) === dsl,
      systemPromptMatched: replay.systemPrompt === systemPrompt,
      promptMatched: replay.attempts[0]?.request === modelAttempts[0]?.request,
      replayAttempts: replay.attempts.length,
      recordedAttempts: modelAttempts.length,
      requestsMatched: replayRequests.length === modelAttempts.length &&
        replayRequests.every((r, i) => r === modelAttempts[i].request),
      unusedReplies: queue.length,
      selectedAttemptMatched: replay.outcome === body.outcome && replay.outcome !== 'error'
        ? replay.selectedAttempt === row.params?.selected_attempt : null,
      fixedCodesMatched: replay.outcome === body.outcome && replay.outcome !== 'error'
        ? JSON.stringify(replay.fixedCodes) === JSON.stringify(autofixStages.at(-1)?.fixed_codes ?? []) : null,
      roundTrip: roundTrip && replay.outcome === body.outcome,
    }

    let rendered = null
    if (document) {
      const resolved = resolveTheme(document)
      const { html, filename } = exportHtml(document, resolved)
      write(join(dir, 'rendered.html'), html)
      write(join(dir, 'markdown.md'), documentToMarkdown(document))
      write(join(dir, 'structured-data.html'), headTags(document))
      json(join(dir, 'jsonld.json'), { headTags: headTags(document) })
      rendered = {
        file: 'rendered.html', filename, sha256: sha(html), bytes: Buffer.byteLength(html),
        theme: resolved.theme ?? null, accent: resolved.colors?.accent ?? null,
      }
    }

    const blockRepairs = modelAttempts.filter((a) => isBlockRepair(a.request)).length
    const fullRetries = Math.max(0, modelAttempts.length - 1 - blockRepairs)
    const sum = (key) => modelAttempts.reduce((total, a) => total + (a[key] ?? 0), 0)
    const sections = document?.sections.map((s) => s.type) ?? []
    const finalAutofix = autofixStages.at(-1)
    const verification = {
      scenario,
      descriptionFile: 'description.md',
      descriptionSha256: sha(description),
      descriptionChars: description.length,
      systemPromptSha256: systemPromptSha,
      systemPromptChars: systemPrompt.length,
      systemPromptBytes: Buffer.byteLength(systemPrompt),
      model: 'GigaChat-3-Ultra',
      paramsActual: { ...GENERATION_PARAMS },
      business: null,
      pipelineVersion: row.pipeline_version,
      promptVersion: row.prompt_version,
      promptBaseVersion: row.prompt_base_version,
      outcome: body.outcome,
      failureReason: body.failureReason ?? null,
      live,
      modelCalls: modelAttempts.length,
      primaryRequests: modelAttempts.length ? 1 : 0,
      blockRepairs,
      fullRetries,
      recoverySource: {
        outcome: body.outcome,
        selectedAttempt: row.params?.selected_attempt ?? null,
        fixedCodes: finalAutofix?.fixed_codes ?? [],
        autofixDiagnostics: finalAutofix?.diagnostics ?? [],
        partialRecovery: (finalAutofix?.fixed_codes ?? []).includes('partial-recovery'),
        blockRepair: (finalAutofix?.fixed_codes ?? []).includes('block-repaired'),
        sectionDowngraded: (finalAutofix?.fixed_codes ?? []).includes('section-downgraded'),
        defaultName: (finalAutofix?.diagnostics ?? []).some((d) => d.code === 'default-name'),
        recoveryLoss: (finalAutofix?.diagnostics ?? []).filter((d) => d.code === 'recovery-loss'),
      },
      tokensIn: sum('tokens_in'),
      tokensOut: sum('tokens_out'),
      tokensCached: sum('precached_prompt_tokens'),
      modelLatencyMs: sum('latency_ms'),
      responseModels: [...new Set(modelAttempts.map((a) => a.response_model).filter(Boolean))],
      finishReasons: modelAttempts.map((a) => a.finish_reason),
      firstReply: firstCheck ? {
        finishReason: first.finish_reason,
        valid: firstCheck.ok,
        reason: firstCheck.ok ? null : firstCheck.reason,
        diagnostics: firstCheck.diagnostics,
      } : null,
      finalDiagnostics: validation,
      diagnosticsErrors: validation.filter((d) => d.severity === 'error').length,
      diagnosticsWarnings: validation.filter((d) => d.severity === 'warning').length,
      technical: { parsedOk, schemaOk, validationErrors: validation.filter((d) => d.severity === 'error').length, roundTrip },
      rendered,
      offlineReplay,
      sections,
      amenities: document ? document.sections.filter((s) => s.type === 'amenities').map((s) => s.items) : [],
      hours: document ? document.sections.filter((s) => s.type === 'hours').map((s) => s.items) : [],
      reviewDates: document ? document.sections.filter((s) => s.type === 'reviews').flatMap((s) => s.items.map((i) => ({ author: i.author, rating: i.rating ?? null, date: i.date ?? null }))) : [],
    }
    json(join(dir, 'verification.json'), verification)
    console.log(`${scenario}: ${body.outcome}, calls=${modelAttempts.length}, blockRepairs=${blockRepairs}, fullRetries=${fullRetries}, wallMs=${wallMs}, first=${firstCheck?.ok}, sectionTypes=${sections.join(',')}`)
    await sleep(2000)
  } catch (error) {
    console.error(`${scenario}: ${error.message}`)
    process.exitCode = 1
  }
}

await vite.close()
console.log('Готово')
