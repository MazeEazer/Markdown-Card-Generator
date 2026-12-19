// Проверка пользовательского сценария на локальном стенде и SQLite по уже сохранённым
// ответам живой серии. Генерация в UI подменяется записанным ответом 04; модель не вызывается.
import { spawn } from 'node:child_process'
import { mkdtempSync, mkdirSync, readFileSync, readdirSync, copyFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

const ORIGIN = 'http://localhost:5173'
const here = fileURLToPath(new URL('.', import.meta.url))
const scenarios = ['01-quiet-leaf', '02-pause', '03-gran', '04-ekaterina', '05-forma', '06-north-shore', '07-contact']
const EXPECT = {
  '01-quiet-leaf': '650',
  '02-pause': 'Капучино',
  '03-gran': 'Камуфляж седины',
  '04-ekaterina': '7000',
  '05-forma': 'Белый берег',
  '06-north-shore': 'Домик «Уют»',
  '07-contact': 'Диагностика',
}
const DOWNLOADS = mkdtempSync(join(tmpdir(), 'md-card-recovery-downloads.'))
const EXPORTS = join(here, 'ui-exports')
mkdirSync(EXPORTS, { recursive: true })
const sleep = (ms) => new Promise((done) => setTimeout(done, ms))

const CHROME = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'
const PORT = 9351
const profile = mkdtempSync(join(tmpdir(), 'md-card-recovery-ui-profile.'))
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
    } catch { /* запуск */ }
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
socket.onmessage = (event) => {
  const message = JSON.parse(event.data)
  if (message.id && pending.has(message.id)) {
    const { done, fail } = pending.get(message.id)
    pending.delete(message.id)
    if (message.error) fail(new Error(message.error.message))
    else done(message.result)
  }
  if (message.method === 'Fetch.requestPaused') {
    const { requestId, request } = message.params
    if (generateStub && request.url.includes('/local/generate') && request.method === 'POST') {
      const body = Buffer.from(JSON.stringify(generateStub)).toString('base64')
      void send('Fetch.fulfillRequest', {
        requestId, responseCode: 200,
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
    const timer = setTimeout(() => { listeners.set(method, list.filter((x) => x !== cb)); fail(new Error('Таймаут ' + method)) }, timeout)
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
  const text = await evaluate('document.body.innerText.slice(0, 600)').catch(() => '')
  throw new Error('Не дождались: ' + label + '\n' + text)
}
const buttonExpr = (label) => '[...document.querySelectorAll("button")].find((item) => item.textContent.trim() === ' + JSON.stringify(label) + ')'
const textareaExpr = 'document.querySelector(\'textarea[aria-label="DSL сайта"]\')'
const previewHas = (text) => 'document.querySelector("#card-preview")?.textContent.includes(' + JSON.stringify(text) + ')'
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
  const name = JSON.parse(readFileSync(join(here, scenario, 'document.json'), 'utf8')).name
  return {
    file: `${scenario}.html`, bytes: Buffer.byteLength(source),
    hasTitle: source.includes(name), hasJsonLd: source.includes('application/ld+json'),
    hasPreviewBody: source.includes('md-export'),
  }
}

await send('Page.enable')
await send('Runtime.enable')
await send('Fetch.enable', { patterns: [{ urlPattern: '*local/generate', requestStage: 'Request' }] })
await send('Page.setDownloadBehavior', { behavior: 'allow', downloadPath: DOWNLOADS }).catch(() => {})
// Чистим только тестовую SQLite-базу перед итоговым прогоном, чтобы осталось 7 сайтов.
for (const site of await fetch(ORIGIN + '/rest/v1/sites').then((r) => r.json())) {
  await fetch(ORIGIN + '/rest/v1/sites?id=eq.' + encodeURIComponent(site.id), { method: 'DELETE' })
}
const results = { origin: ORIGIN, generatedInUi: null, scenarios: {} }

// 04: полный путь UI — форма, подставленный записанный ответ recovered, редактор и предупреждение.
{
  const s = '04-ekaterina'
  const live = JSON.parse(readFileSync(join(here, s, 'live.json'), 'utf8'))
  const dsl = readFileSync(join(here, s, 'final.md'), 'utf8')
  const verification = JSON.parse(readFileSync(join(here, s, 'verification.json'), 'utf8'))
  generateStub = {
    runId: live.runId, outcome: 'recovered', dsl,
    diagnostics: live.diagnostics,
    message: live.message, failureReason: 'invalid-dsl', attempts: verification.modelCalls,
  }
  const loaded = once('Page.loadEventFired')
  await send('Page.navigate', { url: ORIGIN + '/?create=ai' })
  await loaded
  await waitFor('Boolean(document.querySelector("#generate-description"))', 'форма генерации')
  const description = readFileSync(join(here, s, 'description.md'), 'utf8')
  await evaluate(`(() => {
    const el = document.querySelector('#generate-description');
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set.call(el, ${JSON.stringify(description)});
    el.dispatchEvent(new Event('input', { bubbles: true }));
  })()`)
  await waitFor('!(' + buttonExpr('Создать сайт') + ')?.disabled', 'кнопка создания доступна')
  await evaluate('(() => { const b = ' + buttonExpr('Создать сайт') + '; b.click(); return true })()')
  await waitFor('Boolean(' + textareaExpr + ') && location.search.includes("site=")', 'редактор после восстановленного ответа', 30_000)
  await waitFor(previewHas('7000'), 'предпросмотр 04')
  const info = await evaluate(`(() => {
    const aside = document.querySelector('aside[aria-label="Восстановление сайта"]');
    const field = ${textareaExpr};
    const details = aside?.querySelector('details');
    if (details) details.open = true;
    return {
      url: location.href,
      dslMatches: field.value.trim() === ${JSON.stringify(dsl.trim())},
      previewHasName: document.querySelector('#card-preview')?.textContent.includes('Екатерина'),
      warning: aside ? aside.innerText : null,
      details: details ? [...details.querySelectorAll('li')].map((item) => item.textContent) : [],
      hasSave: Boolean(${buttonExpr('Сохранить')}),
      hasExport: Boolean(${buttonExpr('Экспорт HTML')}),
    };
  })()`)
  const sites = await fetch(ORIGIN + '/rest/v1/sites').then((r) => r.json())
  const saved = sites.find((site) => site.id && info.url.includes(site.id))
  const shot = await send('Page.captureScreenshot', { format: 'png' })
  writeFileSync(join(here, 'ui-04-recovered.png'), Buffer.from(shot.data, 'base64'))
  // Сохранение правки и возврат к исходному DSL.
  const marker = 'Проверка сохранения 04'
  const edited = dsl.trimEnd() + '\n\n:::text[Проверка сохранения]\n' + marker + '\n:::\n'
  await setSource(edited)
  await waitFor(previewHas(marker), 'предпросмотр правки 04')
  const persisted = await saveAndReload(marker)
  await waitFor('Boolean(' + textareaExpr + ')', 'редактор после правки')
  await setSource(dsl)
  await waitFor('!(' + previewHas(marker) + ')', 'возврат к исходному DSL')
  const restored = await saveAndReload('Проверка сохранения 04')
  const exportResult = await exportHtml(s)
  results.generatedInUi = {
    ...info, savedInSqlite: Boolean(saved), savedId: saved?.id ?? null,
    savedName: saved?.name ?? null, savedDslMatches: saved?.dsl === dsl,
    editPersisted: persisted, restoredWithoutMarker: !restored, export: exportResult,
  }
  generateStub = null
}

// Остальные шесть сайтов уже сохранены в SQLite через тот же API, что использует приложение.
for (const s of scenarios) {
  if (s === '04-ekaterina') continue
  const dsl = readFileSync(join(here, s, 'final.md'), 'utf8')
  const doc = JSON.parse(readFileSync(join(here, s, 'document.json'), 'utf8'))
  const created = await fetch(ORIGIN + '/rest/v1/sites', {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ user_id: '11111111-1111-4111-8111-111111111111', name: doc.name, dsl, theme: 'auto' }),
  }).then((r) => r.json())
  results.scenarios[s] = { id: created.id, created: true }
}

const order = [...scenarios.filter((s) => s !== '04-ekaterina'), '04-ekaterina']
for (const s of order) {
  if (s === '04-ekaterina') continue
  const dsl = readFileSync(join(here, s, 'final.md'), 'utf8')
  const doc = JSON.parse(readFileSync(join(here, s, 'document.json'), 'utf8'))
  const { id } = results.scenarios[s]
  await send('Page.navigate', { url: ORIGIN + '/?site=' + encodeURIComponent(id) })
  await waitFor('location.search.includes(' + JSON.stringify(id) + ') && Boolean(' + textareaExpr + ')', 'URL и редактор ' + s, 20_000)
  await waitFor('document.body.innerText.includes(' + JSON.stringify(doc.name) + ') && ' + previewHas(EXPECT[s]), 'предпросмотр ' + s, 20_000)
  const info = await evaluate(`(() => ({
    url: location.href,
    dslMatches: ${textareaExpr}.value.trim() === ${JSON.stringify(dsl.trim())},
    previewHasName: document.querySelector('#card-preview')?.textContent.includes(${JSON.stringify(doc.name)}),
    hasWarning: Boolean(document.querySelector('aside[aria-label="Восстановление сайта"]')),
    hasSave: Boolean(${buttonExpr('Сохранить')}),
    hasExport: Boolean(${buttonExpr('Экспорт HTML')}),
  }))()`)
  const marker = 'Проверка сохранения ' + s
  const edited = dsl.trimEnd() + '\n\n:::text[Проверка сохранения]\n' + marker + '\n:::\n'
  await setSource(edited)
  await waitFor(previewHas(marker), 'правка ' + s)
  const persisted = await saveAndReload(marker)
  await waitFor('Boolean(' + textareaExpr + ')', 'редактор после правки ' + s)
  await setSource(dsl)
  await waitFor('!(' + previewHas(marker) + ')', 'возврат ' + s)
  const restored = await saveAndReload('Проверка сохранения ' + s)
  const exportResult = await exportHtml(s)
  results.scenarios[s] = { ...results.scenarios[s], ...info, editPersisted: persisted, restoredWithoutMarker: !restored, export: exportResult }
}
writeFileSync(join(here, 'ui-check.json'), JSON.stringify(results, null, 2) + '\n')
console.log(JSON.stringify(results, null, 1))
chrome.kill('SIGTERM')
process.exit(0)
