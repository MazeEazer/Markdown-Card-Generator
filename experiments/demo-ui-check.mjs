// Проверка пользовательского сценария в локальной демонстрации: генерация из
// архивного ответа, редактор, сохранение, повторное открытие, экспорт HTML и
// публикация по локальному адресу. Запуск: node experiments/demo-ui-check.mjs
import { spawn } from 'node:child_process'
import { mkdtempSync, readFileSync, readdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const ORIGIN = 'http://127.0.0.1:' + (process.env.MD_CARD_DEMO_PORT ?? 4174)
const demo = await fetch(ORIGIN + '/local/demo').then((r) => r.json())
if (demo.mode !== 'replay') throw new Error('Для проверки нужен локальный стенд в режиме архива')
const { description, siteName } = demo
// Вне проекта: Vite не должен перезагружать страницу из-за скачанного файла.
const DOWNLOADS = mkdtempSync(join(tmpdir(), 'md-card-demo-downloads.'))

const CHROME = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'
const PORT = 9345
const profile = mkdtempSync(join(tmpdir(), 'md-card-demo-check-profile.'))
const chrome = spawn(CHROME, [
  '--headless=new', `--remote-debugging-port=${PORT}`, `--user-data-dir=${profile}`,
  '--no-first-run', '--no-default-browser-check', '--disable-gpu', '--hide-scrollbars',
  '--force-color-profile=srgb', '--disable-features=Translate', 'about:blank',
], { stdio: 'ignore' })
const sleep = (ms) => new Promise((done) => setTimeout(done, ms))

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
  if (message.method === 'Page.javascriptDialogOpening') {
    const { message: dialogText } = message.params
    void send('Page.handleJavaScriptDialog', {
      accept: dialogText.startsWith('Опубликовать сайт') || dialogText.startsWith('Сайт опубликован!') || dialogText === 'Удалить раздел?',
    })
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
    try {
      if (await evaluate(expression)) return
    } catch (error) {
      if (Date.now() - started > timeout - 500) throw error
    }
    await sleep(200)
  }
  const text = await evaluate('document.body.innerText.slice(0, 500)').catch(() => '')
  throw new Error('Не дождались: ' + label + '\n' + text)
}

const step = (message) => console.error('[demo-ui] ' + message)
await send('Page.enable')
await send('Runtime.enable')
await send('Page.setDownloadBehavior', { behavior: 'allow', downloadPath: DOWNLOADS }).catch(() => {})
step('Chrome готов')

step('описание получено: ' + description.length)
const loaded = once('Page.loadEventFired')
await send('Page.navigate', { url: ORIGIN + '/?create=ai' })
await loaded
step('страница загружена')
await waitFor('Boolean(document.querySelector("#generate-description"))', 'форма генерации')
step('форма генерации найдена')
const filled = await evaluate(`(() => {
  const element = document.querySelector('#generate-description')
  const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set
  setter.call(element, ${JSON.stringify(description)})
  element.dispatchEvent(new Event('input', { bubbles: true }))
  return element.value.length
})()`)
if (filled !== description.length) throw new Error('Описание не попало в поле: ' + filled)
step('описание вставлено')
await evaluate(`(() => {
  const button = [...document.querySelectorAll('button')].find((item) => item.textContent.trim() === 'Создать сайт')
  if (!button) throw new Error('Нет кнопки «Создать сайт»')
  if (button.disabled) throw new Error('Кнопка «Создать сайт» недоступна')
  button.click()
  return true
})()`)
step('нажата генерация')
await waitFor('Boolean([...document.querySelectorAll("button")].find((item) => item.textContent.trim() === "Сохранить"))', 'редактор после генерации', 60_000)
step('редактор открыт')
const generated = await evaluate(`(() => ({
  name: document.body.innerText.includes(${JSON.stringify(siteName)}) ? ${JSON.stringify(siteName)} : null,
  hasSave: [...document.querySelectorAll('button')].some((item) => item.textContent.trim() === 'Сохранить'),
  hasPublish: [...document.querySelectorAll('button')].some((item) => item.textContent.trim() === 'Опубликовать'),
  text: document.body.innerText.slice(0, 300),
}))()`)
if (!generated.hasSave || !generated.hasPublish) throw new Error('Редактор открылся не полностью')

// Вносим правку, затем ломаем директиву и проверяем последний корректный предпросмотр.
const editMarker = 'Сайт сохранён после правки ' + new Date().toISOString()
const source = await evaluate('document.querySelector(\'textarea[aria-label="DSL сайта"]\').value')
const edited = source.trimEnd() + '\n\n:::text[Проверка сохранения]\n' + editMarker + '\n:::\n'
const broken = edited + '\n:::text[Ошибка]\nНезакрытая директива\n'
const button = (label) => '[...document.querySelectorAll("button")].find((item) => item.textContent.trim() === ' + JSON.stringify(label) + ')'
async function click(label) {
  await evaluate('(() => { const item = ' + button(label) + '; if (!item || item.disabled) throw new Error("Кнопка недоступна"); item.click() })()')
}
async function setSource(value) {
  await evaluate('(() => { const field = document.querySelector(\'textarea[aria-label="DSL сайта"]\');' +
    'field.closest("details").open = true;' +
    'Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value").set.call(field, ' + JSON.stringify(value) + ');' +
    'field.dispatchEvent(new Event("input", { bubbles: true })); })()')
}
const previewContains = (text) => 'document.querySelector("#card-preview")?.textContent.includes(' + JSON.stringify(text) + ')'
async function save() {
  await waitFor('!(' + button('Сохранить') + ')?.disabled', 'доступная кнопка сохранения')
  await click('Сохранить')
  await waitFor('document.body.innerText.includes("сохранено") && !document.body.innerText.includes("не сохранено")', 'сохранение')
}
const setFormField = async (selector, value) => {
  await evaluate(`(() => {
    const el = document.querySelector(${JSON.stringify(selector)});
    Object.getOwnPropertyDescriptor(el.constructor.prototype, "value").set.call(el, ${JSON.stringify(value)});
    el.dispatchEvent(new Event('input', { bubbles: true }));
  })()`)
}
const editorSource = 'document.querySelector(\'textarea[aria-label="DSL сайта"]\').value'
const titleInput = '#site-block-form input:not([type=file])'
await evaluate('document.querySelector(\'[aria-expanded] span[aria-hidden]\') && [...document.querySelectorAll("button")].find(b => b.textContent.includes("Шапка сайта")).click()')
await setFormField(titleInput, 'Проверка формы')
await click('Markdown DSL')
await waitFor(editorSource + '.includes("# Проверка формы") && ' + previewContains('Проверка формы'), 'форма шапки → DSL')
await click('Форма')
await waitFor('document.querySelector("#site-block-form input")?.value === "Проверка формы"', 'DSL → форма шапки')
await click('Отмена')
await evaluate('[...document.querySelectorAll("button")].find(b => b.textContent.includes("Добавить раздел")).click()')
await setFormField(titleInput, 'Проверка раздела')
await setFormField('#site-block-form textarea', 'Содержимое нового раздела.')
await click('Применить')
await waitFor(editorSource + '.includes(":::text[Проверка раздела]")', 'создание раздела из формы')
await evaluate('[...document.querySelectorAll(\'[aria-label="Переместить вверх"]\')].at(-1).click()')
await waitFor(editorSource + '.trimEnd().split("\\n\\n").at(-1).includes(":::contacts")', 'перемещение вверх')
await evaluate(`(() => {
  const handles = document.querySelectorAll('[title="Перетащить раздел"]');
  const dataTransfer = new DataTransfer();
  handles[handles.length - 2].dispatchEvent(new DragEvent('dragstart', { bubbles: true, dataTransfer }));
})()`)
await evaluate(`(() => {
  const target = document.querySelector('[title="Перетащить раздел"]').parentElement.parentElement;
  target.dispatchEvent(new DragEvent('drop', { bubbles: true, dataTransfer: new DataTransfer() }));
})()`)
await waitFor(editorSource + '.match(/\\n:::\\n\\n(:::[^\\n]+)/)?.[1] === ":::text[Проверка раздела]"', 'перетаскивание')
await evaluate('document.querySelector(\'[aria-label="Удалить раздел"]\').click()')
await waitFor('!' + editorSource + '.includes(":::text[Проверка раздела]")', 'удаление раздела')
step('Проверены формы, добавление, перетаскивание и удаление')

const reviewSection = ':::reviews[Проверка отзывов]\n::review{author="Анна" rating="5" date="май 2026"}\n> Первый отзыв.\n:::'
await setSource(source.trimEnd() + '\n\n' + reviewSection)
await waitFor(previewContains('Первый отзыв.'), 'предпросмотр отзыва')
await evaluate('[...document.querySelectorAll("button")].find(b => b.textContent.includes("Проверка отзывов")).click()')
await waitFor('document.querySelector("#site-block-form textarea")?.value === "Первый отзыв."', 'открытие отзыва в форме')
await setFormField('#site-block-form textarea', 'Изменённый отзыв.\n\n::review — буквальный текст.')
await click('Markdown DSL')
await waitFor(editorSource + '.includes("> ::review — буквальный текст.") && ' + previewContains('Изменённый отзыв.'), 'форма отзыва → цитата DSL')
await click('Форма')
await waitFor('document.querySelector("#site-block-form textarea")?.value.includes("::review — буквальный текст.")', 'цитата DSL → форма отзыва')
await click('Отмена')
step('Проверено редактирование многострочного отзыва через форму')

await setSource(edited)
await waitFor(previewContains(editMarker), 'обновление предпросмотра')
await setSource(broken)
await waitFor('Boolean(document.querySelector(\'header [role="alert"]\')?.textContent) && ' +
  '(' + button('Сохранить') + ')?.disabled && (' + button('Опубликовать') + ')?.disabled && ' +
  'document.querySelector(\'textarea[aria-label="DSL сайта"]\').value === ' + JSON.stringify(broken) + ' && ' +
  previewContains(editMarker), 'ошибка DSL, сохранённый ввод и последний корректный предпросмотр')
await setSource(edited)
await waitFor('!document.querySelector(\'header [role="alert"]\')', 'исчезновение ошибки после правки')
await save()
step('Проверены предпросмотр, ошибка DSL и сохранение')

// Возвращаемся к списку и открываем сайт заново.
await evaluate(`(() => {
  const button = [...document.querySelectorAll('button')].find((item) => item.textContent.includes('Назад'))
  button.click()
  return true
})()`)
await waitFor('document.body.innerText.includes("Мои сайты")', 'список сайтов')
const reopened = await evaluate(`(() => {
  const card = [...document.querySelectorAll('li')].find((item) => item.innerText.includes(${JSON.stringify(siteName)}))
  if (!card) throw new Error('В списке нет созданного сайта')
  const open = [...card.querySelectorAll('button')].find((item) => item.textContent.trim() === 'Открыть')
  open.click()
  return true
})()`)
if (!reopened) throw new Error('Не удалось открыть сайт из списка')
await waitFor('Boolean(document.querySelector("textarea[aria-label=\\"DSL сайта\\"]")) || document.body.innerText.includes("Шапка сайта")', 'повторное открытие редактора')
const persisted = await evaluate(`(() => {
  const details = [...document.querySelectorAll('details')].find((item) => item.textContent.includes('Исходный DSL сайта'))
  details.open = true
  return document.querySelector('textarea[aria-label="DSL сайта"]').value.includes(${JSON.stringify(editMarker)})
})()`)
if (!persisted) throw new Error('Правка не сохранилась после повторного открытия')

// Экспорт HTML: ждём файл загрузки и проверяем содержимое.
await evaluate(`(() => {
  const button = [...document.querySelectorAll('button')].find((item) => item.textContent.trim() === 'Экспорт HTML')
  button.click()
  return true
})()`)
let download = null
for (let i = 0; i < 150; i++) {
  const files = readdirSync(DOWNLOADS).filter((name) => name.endsWith('.html'))
  if (files.length) { download = join(DOWNLOADS, files[0]); break }
  await sleep(100)
}
if (!download) throw new Error('Экспорт HTML не создал файл')
const exported = readFileSync(download, 'utf8')
if (!/^<!DOCTYPE html>/i.test(exported.trimStart())) throw new Error('В экспорте нет DOCTYPE')
if (!exported.includes(editMarker)) throw new Error('В экспорте нет сохранённой правки')

// Публикация: кнопка, затем открытие локального адреса.
await evaluate(`(() => {
  const button = [...document.querySelectorAll('button')].find((item) => item.textContent.trim() === 'Опубликовать')
  if (!button) throw new Error('Нет кнопки публикации')
  button.click()
  return true
})()`)
await waitFor('Boolean([...document.querySelectorAll("a")].find((item) => item.textContent.includes("Открыть сайт")))', 'ссылка на опубликованный сайт', 60_000)
const publicUrl = await evaluate(`(() => {
  const link = [...document.querySelectorAll('a')].find((item) => item.textContent.includes('Открыть сайт'))
  return link?.href ?? null
})()`)
if (!publicUrl) throw new Error('Нет адреса публикации')
const publishedResponse = await fetch(publicUrl)
const published = await publishedResponse.text()
if (!publishedResponse.ok) throw new Error('Опубликованный сайт не открылся: ' + publishedResponse.status)
if (!published.includes(editMarker)) throw new Error('Опубликованный HTML не содержит сохранённую правку')
if (!published.includes('<!DOCTYPE html>')) throw new Error('Опубликованный HTML без DOCTYPE')
const republishMarker = 'Повторная публикация ' + new Date().toISOString()
await setSource(edited.replace(editMarker, republishMarker))
await waitFor(previewContains(republishMarker), 'предпросмотр перед повторной публикацией')
await save()
await click('Обновить')
await waitFor('Boolean((' + button('Обновить') + ') && !(' + button('Обновить') + ').disabled)', 'завершение повторной публикации')
const updatedUrl = await evaluate('document.querySelector(\'a[title="Открыть опубликованный сайт"]\').href')
if (updatedUrl !== publicUrl) throw new Error('Адрес изменился при повторной публикации')
const updated = await fetch(updatedUrl)
if (!updated.ok || !(await updated.text()).includes(republishMarker)) throw new Error('HTML не обновился по прежнему адресу')

console.log(JSON.stringify({
  ok: true,
  descriptionChars: description.length,
  generatedName: generated.name,
  editor: { save: generated.hasSave, publish: generated.hasPublish },
  save: { marker: editMarker, persisted },
  reopen: persisted,
  invalidDsl: { diagnostics: true, inputRetained: true, lastPreviewRetained: true, saveAndPublishBlocked: true },
  republish: { sameUrl: true, marker: true },
  export: { file: download, chars: exported.length, doctype: true, marker: true },
  publish: { url: publicUrl, status: publishedResponse.status, chars: published.length, marker: true },
}, null, 2))

socket.close()
chrome.kill('SIGTERM')
