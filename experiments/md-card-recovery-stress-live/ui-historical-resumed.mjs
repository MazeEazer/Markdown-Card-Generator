// Проверка интерфейса стресс-серии B01–B08 на локальном стенде 5174 и отдельной SQLite.
// Живые запросы не выполняются: /local/generate подменяется записанными ответами или
// контролируемыми заглушками, сохранение — локальным REST. Все 7 пригодных сайтов серии
// открываются, редактируются, переоткрываются, экспортируются в HTML и Markdown.
import { spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { copyFileSync, mkdtempSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createServer } from 'vite'

const ORIGIN = process.env.MD_CARD_UI_ORIGIN ?? 'http://127.0.0.1:55184'
const here = fileURLToPath(new URL('.', import.meta.url))
const root = resolve(here, '../..')
const successScenarios = [
  'B01-special-chars', 'B02-multi-paragraph', 'B03-complex-reviews', 'B05-minimal-info',
  'B06-unsupported', 'B07-contradictions', 'B08-max-load',
]
const EXPECT = {
  'scenario-partial': 'Екатерина',
  'B01-special-chars': 'Реставрация угла',
  'B02-multi-paragraph': 'Три истории',
  'B03-complex-reviews': 'Срочный ремонт',
  'B05-minimal-info': 'Ремонт велосипедов',
  'B06-unsupported': 'Тёплый хлеб',
  'B07-contradictions': 'Консультационная студия',
  'B08-max-load': 'Северная гавань',
}
const DOWNLOADS = mkdtempSync(join(tmpdir(), 'md-card-stress-downloads.'))
const EXPORTS = join(here, 'ui-exports-historical')
mkdirSync(EXPORTS, { recursive: true })
const sleep = (ms) => new Promise((done) => setTimeout(done, ms))
const read = (dir, file) => readFileSync(join(here, dir, file), 'utf8')
const json = (dir, file) => JSON.parse(read(dir, file))
const sha = (text) => createHash('sha256').update(text).digest('hex')

// Штатный экспорт Markdown из DSL, сохранённого в SQLite после UI-операций.
const vite = await createServer({
  root, logLevel: 'error', appType: 'custom', server: { middlewareMode: true, hmr: false, watch: null },
})
const { parseDsl } = await vite.ssrLoadModule('/src/document/dsl.ts')
const { documentToMarkdown } = await vite.ssrLoadModule('/src/lib/documentMarkdown.ts')
const markdownFromDsl = (dsl) => documentToMarkdown(parseDsl(dsl).document)

const CHROME = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'
const PORT = Number(process.env.MD_CARD_UI_CDP ?? 9365)
const profile = mkdtempSync(join(tmpdir(), 'md-card-stress-ui-profile.'))
const chrome = spawn(CHROME, [
  '--headless=new', `--remote-debugging-port=${PORT}`, `--user-data-dir=${profile}`,
  '--no-first-run', '--no-default-browser-check', '--disable-gpu', '--hide-scrollbars',
  '--force-color-profile=srgb', '--disable-features=Translate', 'about:blank',
], { stdio: 'ignore' })
process.on('exit', () => chrome.kill('SIGTERM'))

async function target() {
  for (let i = 0; i < 150; i++) {
    try {
      const list = await fetch(`http://127.0.0.1:${PORT}/json/list`).then((r) => r.json())
      const page = list.find((item) => item.type === 'page')
      if (page) return page
    } catch { /* запуск Chrome */ }
    await sleep(100)
  }
  throw new Error('Chrome не открыл DevTools')
}
const page = await target()
const socket = new WebSocket(page.webSocketDebuggerUrl)
await new Promise((done, fail) => { socket.onopen = done; socket.onerror = fail })
let nextId = 0
const pending = new Map()
const listeners = new Map()
let generateStub = null
let failSiteCreate = false
const runtimeExceptions = []
socket.onmessage = (event) => {
  const message = JSON.parse(event.data)
  if (message.id && pending.has(message.id)) {
    const { done, fail } = pending.get(message.id)
    pending.delete(message.id)
    if (message.error) fail(new Error(message.error.message))
    else done(message.result)
  }
  if (message.method === 'Runtime.exceptionThrown') runtimeExceptions.push(message.params.exceptionDetails.text)
  if (message.method === 'Fetch.requestPaused') {
    const { requestId, request } = message.params
    if (request.url.includes('/local/generate') && request.method === 'POST') {
      if (!generateStub) {
        void send('Fetch.failRequest', { requestId, errorReason: 'BlockedByClient' })
        return
      }
      const { failureReason, diagnostics, ...reply } = generateStub
      const body = Buffer.from(JSON.stringify({ ...reply, ...(failureReason ? { failureReason } : {}), ...(diagnostics ? { diagnostics } : {}) })).toString('base64')
      void send('Fetch.fulfillRequest', {
        requestId, responseCode: 200,
        responseHeaders: [{ name: 'content-type', value: 'application/json;charset=utf-8' }],
        body,
      })
    } else if (failSiteCreate && request.url.includes('/rest/v1/sites') && request.method === 'POST') {
      const body = Buffer.from(JSON.stringify({ code: 'test-save-error', message: 'Тестовая ошибка сохранения' })).toString('base64')
      void send('Fetch.fulfillRequest', {
        requestId, responseCode: 500,
        responseHeaders: [{ name: 'content-type', value: 'application/json;charset=utf-8' }],
        body,
      })
    } else {
      void send('Fetch.continueRequest', { requestId })
    }
  }
  if (message.method === 'Page.javascriptDialogOpening') {
    void send('Page.handleJavaScriptDialog', { accept: true })
  }
  for (const callback of listeners.get(message.method) ?? []) callback(message.params)
}
function send(method, params = {}) {
  const id = ++nextId
  return new Promise((done, fail) => {
    pending.set(id, { done, fail })
    socket.send(JSON.stringify({ id, method, params }))
  })
}
function once(method, timeout = 30_000) {
  return new Promise((done, fail) => {
    const list = listeners.get(method) ?? []
    const timer = setTimeout(() => {
      listeners.set(method, list.filter((x) => x !== cb))
      fail(new Error('Таймаут ' + method))
    }, timeout)
    const cb = (params) => {
      clearTimeout(timer)
      listeners.set(method, (listeners.get(method) ?? []).filter((x) => x !== cb))
      done(params)
    }
    list.push(cb)
    listeners.set(method, list)
  })
}
const evaluate = async (expression) => {
  const { result, exceptionDetails } = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true })
  if (exceptionDetails) throw new Error(exceptionDetails.text + ' ' + (exceptionDetails.exception?.description ?? ''))
  return result.value
}
async function waitFor(expression, label, timeout = 30_000) {
  const started = Date.now()
  while (Date.now() - started < timeout) {
    try { if (await evaluate(expression)) return } catch (error) { if (Date.now() - started > timeout - 500) throw error }
    await sleep(200)
  }
  const text = await evaluate('document.body.innerText.slice(0, 800)').catch(() => '')
  throw new Error('Не дождались: ' + label + '\n' + text)
}
const buttonExpr = (label) => '[...document.querySelectorAll("button")].find((item) => item.textContent.trim() === ' + JSON.stringify(label) + ')'
const textareaExpr = 'document.querySelector(\'textarea[aria-label="DSL сайта"]\')'
const previewHas = (text) => 'document.querySelector("#card-preview")?.textContent.includes(' + JSON.stringify(text) + ')'
const siteIds = async () => (await fetch(ORIGIN + '/rest/v1/sites').then((r) => r.json())).map((site) => site.id)
const siteById = async (id) => (await fetch(ORIGIN + '/rest/v1/sites?id=eq.' + encodeURIComponent(id)).then((r) => r.json())).find((site) => site.id === id)
async function setDescription(value) {
  await evaluate(`(() => {
    const el = document.querySelector('#generate-description');
    if (!el) throw new Error('Нет поля описания');
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set.call(el, ${JSON.stringify(value)});
    el.dispatchEvent(new Event('input', { bubbles: true }));
  })()`)
}
async function setSource(value) {
  await evaluate(`(() => {
    const field = ${textareaExpr};
    if (!field) throw new Error('Нет поля DSL сайта');
    const details = field.closest('details'); if (details) details.open = true;
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set.call(field, ${JSON.stringify(value)});
    field.dispatchEvent(new Event('input', { bubbles: true }));
  })()`)
}
async function saveAndReload(marker) {
  await waitFor('!(' + buttonExpr('Сохранить') + ')?.disabled', 'доступная кнопка сохранения')
  await evaluate('(() => { const b = ' + buttonExpr('Сохранить') + '; b.click(); return true })()')
  await waitFor('document.body.innerText.includes("сохранено") && !document.body.innerText.includes("не сохранено")', 'сохранение')
  const loaded = once('Page.loadEventFired')
  await send('Page.reload', { ignoreCache: true })
  await loaded
  await waitFor('Boolean(' + textareaExpr + ')', 'редактор после перезагрузки')
  return await evaluate(`${textareaExpr}.value.includes(${JSON.stringify(marker)})`)
}
async function exportHtml(scenario) {
  const target = mkdtempSync(join(DOWNLOADS, scenario + '-'))
  await send('Page.setDownloadBehavior', { behavior: 'allow', downloadPath: target }).catch(() => {})
  await evaluate('(() => { const b = ' + buttonExpr('Экспорт HTML') + '; if (!b) throw new Error("Нет кнопки экспорта"); b.click(); return true })()')
  let file = null
  for (let i = 0; i < 100; i++) {
    const fresh = readdirSync(target).filter((name) => name.endsWith('.html'))
    if (fresh.length) { file = fresh[0]; break }
    await sleep(150)
  }
  if (!file) throw new Error('Файл экспорта не скачался')
  let source = ''
  for (let i = 0; i < 40; i++) {
    try { source = readFileSync(join(target, file), 'utf8'); break } catch { await sleep(100) }
  }
  if (!source) throw new Error('Файл экспорта недоступен')
  const dest = join(EXPORTS, `${scenario}.html`)
  copyFileSync(join(target, file), dest)
  const scenarioDir = scenario.startsWith('scenario-') ? null : scenario
  const name = scenarioDir ? json('../md-card-recovery-live-control/' + scenarioDir, 'document.json').name : null
  return {
    file: `${scenario}.html`, bytes: Buffer.byteLength(source), sha256: sha(source),
    hasTitle: name ? source.includes(name) : true,
    hasJsonLd: source.includes('application/ld+json'),
    hasPreviewBody: source.includes('md-export'),
  }
}
async function screenshot(name, token) {
  if (token) {
    await evaluate(`(() => {
      const p = document.querySelector('#card-preview');
      if (!p) return;
      const walker = document.createTreeWalker(p, NodeFilter.SHOW_TEXT);
      let node;
      while ((node = walker.nextNode())) {
        if (node.nodeValue.includes(${JSON.stringify(token)})) {
          (node.parentElement ?? p).scrollIntoView({ block: 'center' });
          break;
        }
      }
    })()`)
    await sleep(250)
  }
  const shot = await send('Page.captureScreenshot', { format: 'png' })
  writeFileSync(join(here, name), Buffer.from(shot.data, 'base64'))
  return { file: name, bytes: Buffer.from(shot.data, 'base64').length }
}
async function generateInUi({ scenario, stub, description, expectError = null, expectRecovered = false }) {
  generateStub = stub
  const loaded = once('Page.loadEventFired')
  await send('Page.navigate', { url: ORIGIN + '/?create=ai' })
  await loaded
  await waitFor('Boolean(document.querySelector("#generate-description"))', 'форма генерации')
  await setDescription(description)
  await waitFor('!(' + buttonExpr('Создать сайт') + ')?.disabled', 'кнопка создания доступна')
  await evaluate('(() => { const b = ' + buttonExpr('Создать сайт') + '; b.click(); return true })()')
  if (expectError) {
    await waitFor('document.querySelector(\'[role="alert"]\')?.textContent.includes(' + JSON.stringify(expectError) + ')', 'ошибка генерации/сохранения', 30_000)
    const info = await evaluate(`(() => ({
      url: location.href,
      alert: document.querySelector('[role="alert"]')?.textContent ?? null,
      descriptionKept: document.querySelector('#generate-description')?.value ?? null,
      hasEditor: Boolean(${textareaExpr}),
      siteParameter: new URL(location.href).searchParams.get('site'),
    }))()`)
    generateStub = null
    return info
  }
  await waitFor('Boolean(' + textareaExpr + ') && location.search.includes("site=")', 'редактор после генерации', 30_000)
  await waitFor(previewHas(EXPECT[scenario] ?? 'Новый сайт'), 'предпросмотр ' + scenario)
  const info = await evaluate(`(() => {
    const aside = document.querySelector('aside[aria-label="Восстановление сайта"]');
    const field = ${textareaExpr};
    return {
      url: location.href,
      siteId: new URL(location.href).searchParams.get('site'),
      dslMatches: field.value.trim() === ${JSON.stringify(stub.dsl.trim())},
      previewText: document.querySelector('#card-preview')?.innerText ?? '',
      warning: aside ? aside.innerText : null,
      hasWarning: Boolean(aside),
      hasSave: Boolean(${buttonExpr('Сохранить')}),
      hasExport: Boolean(${buttonExpr('Экспорт HTML')}),
    };
  })()`)
  generateStub = null
  return info
}

await send('Page.enable')
await send('Runtime.enable')
await send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 1100, deviceScaleFactor: 1, mobile: false })
await send('Fetch.enable', { patterns: [
  { urlPattern: '*local/generate', requestStage: 'Request' },
  { urlPattern: '*rest/v1/sites*', requestStage: 'Request' },
] })
await send('Page.setDownloadBehavior', { behavior: 'allow', downloadPath: DOWNLOADS }).catch(() => {})

// Чистим только локальную тестовую SQLite-базу стресс-стенда.
for (const site of await fetch(ORIGIN + '/rest/v1/sites').then((r) => r.json())) {
  await fetch(ORIGIN + '/rest/v1/sites?id=eq.' + encodeURIComponent(site.id), { method: 'DELETE' })
}
const results = {
  origin: ORIGIN,
  generatedInUi: {},
  recoveryScenarios: {},
  errorScenarios: {},
  scenarios: {},
  visualChecks: {},
  screenshots: {},
  markdownExportMethod: 'documentToMarkdown(parseDsl(savedSqliteDsl).document), тот же штатный экспорт, что используется в приложении',
}


for (const name of readdirSync(resolve(here, '../md-card-recovery-live-control')).filter(name => /^\d\d-/.test(name)).sort()) {
  const relative = '../md-card-recovery-live-control/' + name
  const live = json(relative, 'live.json')
  const dsl = read(relative, 'final.md')
  const document = json(relative, 'document.json')
  EXPECT[name] = document.name
  const info = await generateInUi({ scenario: name, description: read(relative, 'description.md'),
    stub: { ...live, dsl, attempts: live.responseAttempts } })
  if (!info.dslMatches || info.hasWarning !== (live.outcome === 'recovered')) throw Error(name)
  const marker = 'Офлайн-проверка сохранения ' + name
  await setSource(dsl.trimEnd() + '\n\n:::text[Проверка]\n' + marker + '\n:::\n')
  await waitFor(previewHas(marker), 'изменение')
  if (!await saveAndReload(marker)) throw Error('Редактирование: ' + name)
  await setSource(dsl)
  if (await saveAndReload(marker)) throw Error('Восстановление исходника: ' + name)
  const saved = await siteById(info.siteId)
  const markdown = markdownFromDsl(saved.dsl)
  const html = await exportHtml(name)
  JSON.parse(readFileSync(join(EXPORTS, html.file), 'utf8').match(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/)[1])
  results.scenarios[name] = { automaticEditor: true, editedAndReopened: true, dslMatches: saved.dsl === dsl,
    markdownMatches: markdown === read(relative, 'markdown.md'), html }
  console.log(name, 'OK')
}
results.runtimeExceptions = runtimeExceptions
writeFileSync(join(here, 'ui-historical-resumed.json'), JSON.stringify(results, null, 2) + '\n')
chrome.kill('SIGTERM')
await vite.close()
process.exit(0)
