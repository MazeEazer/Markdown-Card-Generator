// Скриншоты итоговых сайтов в настоящем Chrome через DevTools Protocol.
// Мобильное разрешение 390×844 и компьютерное 1440×900, полная высота страницы.
// Запуск: node experiments/final-live-shots.mjs
import { spawn } from 'node:child_process'
import { mkdirSync, mkdtempSync, readdirSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'

const OUT = resolve(process.env.OUT ?? 'experiments/results/final-live-2026-12-08')
const SHOTS = join(OUT, 'screenshots')
mkdirSync(SHOTS, { recursive: true })

const CHROME = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'
const PORT = 9343
const profile = mkdtempSync(join(process.env.TMPDIR || '/tmp', 'md-card-final-shots-profile.'))
const chrome = spawn(CHROME, [
  '--headless=new',
  `--remote-debugging-port=${PORT}`,
  `--user-data-dir=${profile}`,
  '--no-first-run',
  '--no-default-browser-check',
  '--disable-gpu',
  '--hide-scrollbars',
  '--force-color-profile=srgb',
  '--disable-features=Translate',
  'about:blank',
], { stdio: 'ignore' })

const sleep = (ms) => new Promise((done) => setTimeout(done, ms))

async function target() {
  for (let i = 0; i < 100; i++) {
    try {
      const list = await fetch(`http://127.0.0.1:${PORT}/json/list`).then((r) => r.json())
      const page = list.find((item) => item.type === 'page')
      if (page) return page
    } catch { /* Chrome ещё запускается */ }
    await sleep(100)
  }
  throw new Error('Chrome не открыл DevTools')
}

process.on('exit', () => chrome.kill('SIGTERM'))
const page = await target()
const socket = new WebSocket(page.webSocketDebuggerUrl)
await new Promise((done, fail) => { socket.onopen = done; socket.onerror = fail })
let nextId = 0
const pending = new Map()
const listeners = new Map()
socket.onmessage = (event) => {
  const message = JSON.parse(event.data)
  if (message.id && pending.has(message.id)) {
    const { done, fail } = pending.get(message.id)
    pending.delete(message.id)
    if (message.error) fail(new Error(message.error.message))
    else done(message.result)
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
function once(method, timeout = 15_000) {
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

await send('Page.enable')
await send('Runtime.enable')
// Снимаем локальный HTML с запасными шрифтами без ожидания внешних ресурсов.
await send('Network.enable')
await send('Network.setBlockedURLs', { urls: ['http://*', 'https://*'] })

const cases = readdirSync(join(OUT, 'sites')).filter((name) => name.endsWith('.html')).sort()
const viewports = [
  { name: 'mobile', width: 390, height: 844, dpr: 2, mobile: true },
  { name: 'desktop', width: 1440, height: 900, dpr: 1, mobile: false },
]

for (const file of cases) {
  const caseId = file.replace(/\.html$/, '')
  const url = 'file://' + join(OUT, 'sites', file)
  for (const viewport of viewports) {
    await send('Emulation.setDeviceMetricsOverride', {
      width: viewport.width, height: viewport.height,
      deviceScaleFactor: viewport.dpr, mobile: viewport.mobile,
    })
    const loaded = once('Page.domContentEventFired')
    await send('Page.navigate', { url })
    await loaded
    await send('Runtime.evaluate', { expression: 'document.fonts.ready', awaitPromise: true })
    await sleep(1200)
    const { result } = await send('Runtime.evaluate', {
      expression: `(() => { window.scrollTo(0, 0); return { height: Math.max(document.documentElement.scrollHeight, document.body.scrollHeight, innerHeight), width: Math.max(document.documentElement.scrollWidth, innerWidth) } })()`,
      returnByValue: true,
    })
    const height = Math.min(Math.ceil(result.value.height), 20_000)
    const width = Math.ceil(result.value.width)
    const shot = await send('Page.captureScreenshot', {
      format: 'png',
      fromSurface: true,
      captureBeyondViewport: true,
      clip: { x: 0, y: 0, width, height, scale: 1 },
    })
    writeFileSync(join(SHOTS, `${caseId}-${viewport.name}.png`), Buffer.from(shot.data, 'base64'))
    if (viewport.name === 'mobile') {
      const fold = await send('Page.captureScreenshot', { format: 'png', fromSurface: true })
      writeFileSync(join(SHOTS, `${caseId}-mobile-fold.png`), Buffer.from(fold.data, 'base64'))
    }
    console.log(caseId, viewport.name, `${width}x${height}`)
  }
}

socket.close()
chrome.kill('SIGTERM')
