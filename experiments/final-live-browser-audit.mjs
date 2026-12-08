// Проверка готовых сайтов в настоящем Chrome на мобильном и компьютерном
// разрешениях: переполнение, читаемость, контраст, размеры кнопок, контакты,
// карта, расписание и видимость секций. Скриншоты снимает final-live-shots.mjs.
// Запуск: node experiments/final-live-browser-audit.mjs
import { spawn } from 'node:child_process'
import { mkdirSync, mkdtempSync, readdirSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'

const OUT = resolve(process.env.OUT ?? 'experiments/results/final-live-2026-12-08')
const CHROME = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'
const PORT = 9334
const profile = mkdtempSync(join(process.env.TMPDIR || '/tmp', 'md-card-final-audit-profile.'))
const chrome = spawn(CHROME, [
  '--headless=new', `--remote-debugging-port=${PORT}`, `--user-data-dir=${profile}`,
  '--no-first-run', '--no-default-browser-check', '--disable-gpu', '--hide-scrollbars',
  '--force-color-profile=srgb', '--disable-features=Translate', 'about:blank',
], { stdio: 'ignore' })
const sleep = (ms) => new Promise((done) => setTimeout(done, ms))

async function target() {
  for (let i = 0; i < 100; i++) {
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
function once(method, timeout = 20_000) {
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

const auditExpression = String.raw`
(() => {
  const parse = (value) => {
    const m = value.match(/rgba?\(([\d.]+)[,\s]+([\d.]+)[,\s]+([\d.]+)(?:[,\s/]+([\d.]+))?\)/)
    if (!m) return null
    return { r: +m[1], g: +m[2], b: +m[3], a: m[4] === undefined ? 1 : +m[4] }
  }
  const over = (top, bottom) => ({
    r: top.r * top.a + bottom.r * (1 - top.a),
    g: top.g * top.a + bottom.g * (1 - top.a),
    b: top.b * top.a + bottom.b * (1 - top.a), a: 1,
  })
  const background = (element) => {
    const layers = []
    for (let node = element; node; node = node.parentElement) {
      const style = getComputedStyle(node)
      const color = parse(style.backgroundColor)
      if (color && color.a > 0) layers.push(color)
      if (color && color.a >= 0.999) break
    }
    let result = { r: 255, g: 255, b: 255, a: 1 }
    for (const layer of layers.reverse()) result = over(layer, result)
    return result
  }
  const luminance = ({ r, g, b }) => {
    const channel = (value) => {
      value /= 255
      return value <= 0.03928 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4
    }
    return 0.2126 * channel(r) + 0.7152 * channel(g) + 0.0722 * channel(b)
  }
  const ratio = (a, b) => {
    const l1 = luminance(a), l2 = luminance(b)
    return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05)
  }
  const path = (element) => {
    const parts = []
    for (let node = element; node && node !== document.body && parts.length < 4; node = node.parentElement) {
      let part = node.tagName.toLowerCase()
      if (node.className && typeof node.className === 'string') part += '.' + node.className.trim().split(/\s+/).slice(0, 2).join('.')
      parts.unshift(part)
    }
    return parts.join(' > ')
  }
  const textNodes = []
  const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT)
  while (walker.nextNode()) {
    const text = walker.currentNode.textContent.replace(/\s+/g, ' ').trim()
    if (!text) continue
    const element = walker.currentNode.parentElement
    const style = getComputedStyle(element)
    if (style.display === 'none' || style.visibility === 'hidden' || +style.opacity === 0) continue
    const rect = element.getBoundingClientRect()
    if (rect.width < 1 || rect.height < 1) continue
    const fg = parse(style.color)
    if (!fg) continue
    const bg = background(element)
    const contrast = ratio(fg, bg)
    const size = parseFloat(style.fontSize)
    const weight = parseInt(style.fontWeight, 10) || 400
    const large = size >= 24 || (size >= 18.66 && weight >= 700)
    textNodes.push({ text: text.slice(0, 70), path: path(element), color: style.color, bg: 'rgb(' + [bg.r, bg.g, bg.b].map(Math.round).join(',') + ')', contrast: +contrast.toFixed(2), size, weight, large, ok: contrast >= (large ? 3 : 4.5) })
  }
  const small = textNodes.filter((node) => node.size < 12)
  const lowContrast = textNodes.filter((node) => !node.ok)
  const overflow = []
  const clipped = []
  for (const element of document.querySelectorAll('body *')) {
    const style = getComputedStyle(element)
    if (style.display === 'none' || style.visibility === 'hidden') continue
    if (element.tagName === 'IFRAME' || element.tagName === 'SCRIPT' || element.tagName === 'STYLE') continue
    const rect = element.getBoundingClientRect()
    if (rect.width < 1 || rect.height < 1) continue
    if (rect.right > innerWidth + 1 || rect.left < -1) {
      overflow.push({ path: path(element), left: Math.round(rect.left), right: Math.round(rect.right), width: Math.round(rect.width) })
    }
    if ((style.overflowX === 'hidden' || style.whiteSpace === 'nowrap') && element.scrollWidth > element.clientWidth + 2) {
      clipped.push({ path: path(element), text: (element.textContent || '').trim().slice(0, 60), scrollWidth: element.scrollWidth, clientWidth: element.clientWidth })
    }
  }
  const interactive = [...document.querySelectorAll('a, button, summary')].map((element) => {
    const rect = element.getBoundingClientRect()
    return { text: (element.textContent || element.getAttribute('aria-label') || '').trim().slice(0, 50), tag: element.tagName.toLowerCase(), href: element.getAttribute('href'), width: Math.round(rect.width), height: Math.round(rect.height), visible: rect.width > 0 && rect.height > 0 }
  }).filter((item) => item.visible)
  const smallTargets = interactive.filter((item) => item.width < 40 || item.height < 40)
  const sections = [...document.querySelectorAll('section')].map((element) => {
    const rect = element.getBoundingClientRect()
    const style = getComputedStyle(element)
    return { title: element.querySelector('h2')?.textContent?.trim() ?? '', top: Math.round(rect.top + scrollY), height: Math.round(rect.height), opacity: +style.opacity }
  })
  const headings = [...document.querySelectorAll('h1, h2, h3')].map((element) => ({ level: element.tagName.toLowerCase(), text: element.textContent.trim() }))
  const iframes = [...document.querySelectorAll('iframe')].map((element) => {
    const rect = element.getBoundingClientRect()
    return { src: element.getAttribute('src')?.slice(0, 80), width: Math.round(rect.width), height: Math.round(rect.height) }
  })
  const links = interactive.filter((item) => item.tag === 'a' && item.href).map((item) => ({ text: item.text, href: item.href }))
  const bodyRect = document.body.getBoundingClientRect()
  return {
    viewport: { width: innerWidth, height: innerHeight, dpr: devicePixelRatio },
    page: { width: Math.max(document.documentElement.scrollWidth, bodyRect.width), height: Math.max(document.documentElement.scrollHeight, bodyRect.height) },
    horizontalOverflow: document.documentElement.scrollWidth > innerWidth + 1,
    horizontalOverflowCount: overflow.length,
    overflowSamples: overflow.slice(0, 8),
    clippedCount: clipped.length,
    clippedSamples: clipped.slice(0, 5),
    textCount: textNodes.length,
    minFontSize: textNodes.length ? Math.min(...textNodes.map((node) => node.size)) : null,
    smallFontCount: small.length,
    smallFontSamples: small.slice(0, 5),
    lowContrastCount: lowContrast.length,
    lowContrastSamples: lowContrast.slice(0, 8),
    interactiveCount: interactive.length,
    smallTargetCount: smallTargets.length,
    smallTargetSamples: smallTargets.slice(0, 8),
    sections,
    headings,
    iframes,
    links,
    title: document.title,
    bodyBackground: getComputedStyle(document.querySelector('.md-site') || document.body).backgroundColor,
  }
})()
`

const cases = readdirSync(join(OUT, 'sites')).filter((name) => name.endsWith('.html')).sort()
const viewports = [
  { name: 'mobile', width: 390, height: 844, dpr: 2, mobile: true },
  { name: 'desktop', width: 1440, height: 900, dpr: 1, mobile: false },
]
const results = []
for (const file of cases) {
  const caseId = file.replace(/\.html$/, '')
  const url = 'file://' + join(OUT, 'sites', file)
  for (const viewport of viewports) {
    await send('Emulation.setDeviceMetricsOverride', {
      width: viewport.width, height: viewport.height, deviceScaleFactor: viewport.dpr, mobile: viewport.mobile,
    })
    const loaded = once('Page.loadEventFired')
    await send('Page.navigate', { url })
    await loaded
    await send('Runtime.evaluate', { expression: 'document.fonts.ready', awaitPromise: true })
    await sleep(1200)
    const { result } = await send('Runtime.evaluate', { expression: auditExpression, returnByValue: true })
    results.push({ case: caseId, viewportName: viewport.name, ...result.value })
    const item = result.value
    console.log(`${caseId} ${viewport.name}: overflow=${item.horizontalOverflowCount} clipped=${item.clippedCount} ` +
      `text=${item.textCount} minFont=${item.minFontSize} lowContrast=${item.lowContrastCount} ` +
      `smallTargets=${item.smallTargetCount} sections=${item.sections.length} hidden=${item.sections.filter((s) => s.opacity < 0.99).length}`)
  }
}
mkdirSync(join(OUT, 'browser'), { recursive: true })
writeFileSync(join(OUT, 'browser', 'layout-audit.json'), JSON.stringify(results, null, 2) + '\n')
const problems = results.filter((item) => item.horizontalOverflow || item.clippedCount || item.lowContrastCount || (item.viewportName === 'mobile' && item.smallTargetCount > 6))
writeFileSync(join(OUT, 'browser', 'problems.json'), JSON.stringify(problems, null, 2) + '\n')
console.log(`Проблемных комбинаций: ${problems.length}/${results.length}`)
socket.close()
chrome.kill('SIGTERM')
