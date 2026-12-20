import { parseDsl, serializeDsl } from '../src/document/dsl.ts'
import { documentToMarkdown } from '../src/lib/documentMarkdown.ts'
import { isDeepStrictEqual, parseArgs } from 'node:util'
import { pathToFileURL } from 'node:url'
import { join, resolve } from 'node:path'
import { mkdirSync, readFileSync, readdirSync, renameSync, writeFileSync, existsSync } from 'node:fs'
import { createServer } from 'vite'
import { convertStoredDsl } from '../scripts/legacy/siteDsl.ts'
import { documentSchema } from '../src/document/schema/document.ts'
import { toCardData } from '../scripts/legacy/cardData.ts'
import { validateDocument } from '../src/document/validate.ts'
import { normalizePrice, parsePrice } from '../src/document/domain/price.ts'
import { parseRussianPhone } from '../src/document/domain/phone.ts'
import { contactLinks, usernameFromLink } from '../src/document/domain/contactLinks.ts'
import { resolveTheme } from '../src/lib/themeEngine.ts'

export const DEFAULT_OUT = 'experiments/results/latest'
const EXPERT_CRITERIA = [
  'Полнота исходной информации', 'Фактическая достоверность', 'Корректность DSL',
  'Обоснованность выбора компонентов', 'Качество текста',
]

export function readJson(path) {
  return JSON.parse(readFileSync(path, 'utf8'))
}

export function saveJson(path, data) {
  const temp = `${path}.${process.pid}.tmp`
  writeFileSync(temp, JSON.stringify(data, null, 2) + '\n', { mode: 0o600 })
  renameSync(temp, path)
}

const norm = (value) => String(value ?? '').toLowerCase().replaceAll('ё', 'е')
  .replace(/[^\p{L}\p{N}]+/gu, ' ').trim()
const matches = (value, pattern) => new RegExp(pattern, 'u').test(norm(value))
const priceKey = (value) => {
  const text = String(value ?? '').trim().replace(/^от\s+(\d+)\s+до\s+(\d+)(.*)$/iu, '$1–$2$3')
  if (/^бесплатно$|^бесплатная$/iu.test(text)) return 'free'
  if (/^(?:по договор[её]нности|договорная)$/iu.test(text)) return 'negotiable'
  const price = parsePrice(normalizePrice(text) ?? text)
  return price ? JSON.stringify(price) : null
}

function priceEntries(card) {
  const entries = []
  for (const section of card.sections) {
    if (section.type === 'services') {
      entries.push(...section.services.map(({ title, price, duration }) => ({ title, price, duration, table: false })))
    }
    if (section.type !== 'table') continue
    const { headers, rows } = section.table
    const name = headers.findIndex((header) => /назван|наименова|курс|услуг|позици|напит|блюдо/u.test(norm(header)))
    const price = headers.findIndex((header) => /цен|стоим|руб/u.test(norm(header)))
    const duration = headers.findIndex((header) => /длитель|продолж|срок|недел/u.test(norm(header)))
    if (name < 0 || price < 0 || name === price) continue
    const headerHasWeeks = /недел/u.test(norm(headers[duration]))
    for (const row of rows) {
      entries.push({
        title: row[name], price: row[price], table: true,
        duration: headerHasWeeks && /^\d+$/.test(row[duration]) ? `${row[duration]} недели` : row[duration],
      })
    }
  }
  return entries
}

function dayValue(rows, day) {
  const entries = rows.filter(({ days }) => days.includes(day))
  if (entries.length !== 1) return null
  const { closed, allDay, open, close } = entries[0]
  if (closed) return 'closed'
  if (allDay) return 'all-day'
  return `${open}–${close}`
}

function accentFamily(accent) {
  const parts = /^#([\da-f]{2})([\da-f]{2})([\da-f]{2})$/i.exec(accent)
  if (!parts) return null
  const [r, g, b] = parts.slice(1).map((part) => parseInt(part, 16))
  const max = Math.max(r, g, b)
  const chroma = max - Math.min(r, g, b)
  if (chroma < 24) return null
  let hue
  if (max === r) hue = (g - b) / chroma
  else if (max === g) hue = 2 + (b - r) / chroma
  else hue = 4 + (r - g) / chroma
  hue = (hue * 60 + 360) % 360
  if (hue < 20 || hue >= 345) return 'red'
  if (hue >= 190 && hue < 255) return 'blue'
  if (hue >= 255 && hue < 315) return 'purple'
  return null
}

function exactAddress(value, { street, number }) {
  // Улица и номер должны идти рядом. Пробелы и знаки пунктуации нормализованы.
  return new RegExp(`(?:^| )${norm(street)} (?:(?:д|дом) )?${number}(?: |$)`, 'u').test(norm(value))
}

function objective(check, { document, card, record, diagnostics }) {
  const contacts = document?.sections.find(({ type }) => type === 'contacts')
  const locations = document?.sections.flatMap((section) => section.type === 'map' ? [section.address] :
    section.type === 'text' ? [section.content] : [])
  switch (check.kind) {
    case 'http': return record.httpStatus === check.value
    case 'outcome': return record.outcome === check.value
    case 'failure-reason': return record.failureReason === check.value
    case 'no-markdown': return record.document == null && record.markdown == null
    case 'field':
      if (check.field === 'city') return locations.some((value) => norm(value).split(' ').includes(norm(check.value)))
      return check.pattern ? matches(document[check.field], check.pattern) : norm(document[check.field]) === norm(check.value)
    case 'address': return locations.some((value) => exactAddress(value, check))
    case 'price': {
      const expected = priceKey(check.value)
      const entries = priceEntries(card).filter((entry) => matches(entry.title, check.name))
      return expected !== null && entries.length > 0 && entries.every((entry) =>
        priceKey(entry.price) === expected && (!check.table || entry.table) &&
        (!check.duration || /^(\d+) недел\p{L}*$/u.exec(norm(entry.duration))?.[1] === check.duration))
    }
    case 'priced-count': return new Set(priceEntries(card).filter((entry) => priceKey(entry.price)).map(({ title }) => norm(title))).size === check.value
    case 'hours': {
      const rows = card.sections.flatMap((section) => section.type === 'hours' ? section.hours : [])
      return check.days.every((day) => dayValue(rows, day) === check.value)
    }
    case 'contact': {
      if (check.contact === 'phone') {
        return parseRussianPhone(contacts?.phone ?? '')?.e164 === check.value
      }
      const value = contacts?.[check.contact] ?? ''
      return (usernameFromLink(check.contact, value) ?? value).toLowerCase() === check.value
    }
    case 'no-contacts': return !contactLinks(contacts).length && !document.links?.length
    case 'booking-phone': return contactLinks(contacts).some(({ kind, href }) => kind === 'phone' && href)
    case 'amenity': return card.sections.some((section) =>
      section.type === 'amenities' && section.amenities.some(({ key }) => key === check.key)) === check.present
    case 'review': return card.sections.some((section) => section.type === 'reviews' && section.reviews.some((review) =>
      norm(review.text) === norm(check.text) && matches(review.author, `^${check.author}$`) && review.rating === check.rating))
    case 'section': return document.sections.some(({ type }) => type === check.type)
    case 'no-section': return document.sections.every(({ type }) => type !== check.type)
    case 'theme': return check.options.includes(resolveTheme(document).theme)
    case 'accent': return accentFamily(resolveTheme(document).colors.accent) === check.value
    case 'diagnostic': return diagnostics.some(({ code }) => code === check.code)
    case 'private-address': return !card.sections.some(({ type }) => type === 'map') &&
      !exactAddress(JSON.stringify(document), check)
    default: throw new Error(`Неизвестный вид проверки: ${check.kind}`)
  }
}

export function inspectSite(record) {
  let document = null
  let card = null
  let parseError = null
  let roundTripError = null
  let roundTrip = null
  let structural = null
  let diagnostics = null
  const jsonRecord = record.documentFormat === 'json'
  const dslRecord = record.documentFormat === 'dsl'
  const hasContent = Boolean(jsonRecord ? record.document : record.markdown)
  if (hasContent) {
    try {
      const parsed = documentSchema.safeParse(record.document)
      document = parsed.success ? parsed.data : parseDsl(convertStoredDsl({
        dsl: dslRecord ? record.markdown : null, document: record.document, markdown: record.markdown,
      })).document
      card = toCardData(document)
    } catch (error) {
      parseError = error.message
      structural = false
    }
    if (document) {
      const structure = documentSchema.safeParse(document)
      structural = structure.success
      diagnostics = validateDocument(document)
      if (!structure.success) {
        diagnostics.push(...structure.error.issues.map((issue) => ({
          severity: 'error', code: 'document-schema', field: issue.path.join('.'), message: issue.message,
        })))
      }
      try {
        if (!isDeepStrictEqual(parseDsl(serializeDsl(document)).document, document)) {
          throw new Error('DSL меняет содержимое при повторном чтении.')
        }
        roundTrip = jsonRecord ? null : true
      } catch (error) {
        roundTrip = false
        roundTripError = error.message
      }
    }
  }

  const context = { document, card, record, diagnostics }
  const checks = record.case.checks.map((check) => {
    let result = 'unavailable'
    if (check.kind === 'expert') result = 'expert'
    else if (record.state === 'complete' && ((document && card) || ['http', 'outcome', 'failure-reason', 'no-markdown'].includes(check.kind))) {
      result = objective(check, context) ? 'pass' : 'fail'
    }
    return { kind: check.kind, label: check.label, result }
  })

  const logs = record.journal?.rows ?? null
  const models = logs?.filter(({ stage }) => stage === 'model')
  const first = models?.find(({ attempt }) => attempt === 1)
  const final = logs?.find(({ is_final }) => is_final)
  const reached = models?.filter(({ reached_model }) => reached_model)
  const completeModelLog = Number.isInteger(record.attempts) && models?.length === record.attempts
  const sum = (field) => completeModelLog && reached?.length && reached.every((row) => Number.isFinite(row[field]))
    ? reached.reduce((total, row) => total + row[field], 0) : null

  const success = record.state === 'complete' ? Boolean(document && card && structural && roundTrip !== false &&
    !diagnostics.some(({ severity }) => severity === 'error') && ['success', 'valid', 'recovered', 'length'].includes(record.outcome)) : null
  const repairNeeded = Array.isArray(first?.diagnostics)
    ? first.diagnostics.some(({ code }) => ['json-syntax', 'json-schema', 'dsl-syntax', 'dsl-schema'].includes(code)) : null
  return {
    ...record, markdown: jsonRecord && document ? documentToMarkdown(document) : record.markdown, document, card, checks, parseError, roundTripError, diagnostics,
    metadata: {
      requestedModel: record.model, responseModel: final
        ? models.find(({ attempt }) => attempt === final.attempt)?.response_model ?? null : null,
      params: final?.params ?? null, promptVersion: final?.prompt_version ?? null,
      promptBaseVersion: final?.prompt_base_version ?? null, pipelineVersion: final?.pipeline_version ?? null,
      rawReplies: models?.map(({ attempt, output, finish_reason, error, reached_model }) =>
        ({ attempt, output, finishReason: finish_reason, error, reachedModel: reached_model })) ?? null,
      fixedCodes: final?.fixed_codes ?? null,
      modelLatencyMs: sum('latency_ms'), tokensIn: sum('tokens_in'), tokensOut: sum('tokens_out'),
      tokensPrecached: sum('precached_prompt_tokens'),
      errors: final?.errors_count ?? null, warnings: final?.warnings_count ?? null,
    },
    metrics: {
      success, firstAttempt: success === null || (success && !Number.isInteger(record.attempts))
        ? null : success && record.attempts === 1,
      repairNeeded, repairRequested: repairNeeded === null || !Number.isInteger(record.attempts)
        ? null : repairNeeded && record.attempts === 2,
      structural, parsed: hasContent ? document !== null : null, roundTrip,
      passed: checks.filter(({ result }) => result === 'pass').length,
      failed: checks.filter(({ result }) => result === 'fail').length,
      unavailable: checks.filter(({ result }) => result === 'unavailable').length,
      expert: checks.filter(({ result }) => result === 'expert').length,
    },
  }
}

function csv(rows, columns) {
  const cell = (value) => {
    if (value === null || value === undefined) return ''
    let text = String(value)
    // Защита при открытии CSV в табличном редакторе.
    if (typeof value === 'string' && /^[\s]*[=+@-]/.test(text)) text = "'" + text
    return /[",\r\n]/.test(text) ? '"' + text.replaceAll('"', '""') + '"' : text
  }
  return '\uFEFF' + [columns.join(','), ...rows.map((row) => columns.map((key) => cell(row[key])).join(','))].join('\r\n') + '\r\n'
}

function spread(values) {
  const sorted = values.filter(Number.isFinite).sort((a, b) => a - b)
  const n = sorted.length
  if (!n) return { n, mean: null, median: null, min: null, max: null }
  return {
    n, mean: sorted.reduce((total, value) => total + value, 0) / n,
    median: (sorted[Math.floor((n - 1) / 2)] + sorted[Math.floor(n / 2)]) / 2,
    min: sorted[0], max: sorted[n - 1],
  }
}

function countChecks(records, kinds) {
  const values = records.flatMap(({ checks }) => checks.filter(({ kind }) => kinds.includes(kind)))
  return Object.fromEntries(['pass', 'fail', 'unavailable'].map((state) =>
    [state, values.filter(({ result }) => result === state).length]))
}

function aggregate(records) {
  const rates = {}
  for (const key of ['success', 'firstAttempt', 'repairNeeded', 'repairRequested', 'structural', 'parsed', 'roundTrip']) {
    const known = records.map(({ metrics }) => metrics[key]).filter((value) => typeof value === 'boolean')
    rates[key] = { n: known.length, passed: known.filter(Boolean).length }
  }
  const facts = Object.fromEntries(['passed', 'failed', 'unavailable', 'expert'].map((key) =>
    [key, records.reduce((sum, { metrics }) => sum + metrics[key], 0)]))
  return {
    runs: records.length, rates, facts,
    contacts: countChecks(records, ['contact', 'no-contacts', 'booking-phone']),
    prices: countChecks(records, ['price', 'priced-count']),
    hours: countChecks(records, ['hours']),
    httpMs: spread(records.map(({ elapsedMs }) => elapsedMs)),
    totalMs: spread(records.map(({ totalElapsedMs }) => totalElapsedMs)),
    modelMs: spread(records.map(({ metadata }) => metadata.modelLatencyMs)),
    tokensIn: spread(records.map(({ metadata }) => metadata.tokensIn)),
    tokensOut: spread(records.map(({ metadata }) => metadata.tokensOut)),
    tokensPrecached: spread(records.map(({ metadata }) => metadata.tokensPrecached)),
  }
}

const mdCell = (value) => String(value ?? '—').replaceAll('|', '\\|').replace(/[\r\n]+/g, ' ')
const displayRate = ({ n, passed }) => n ? `${passed}/${n} (${(100 * passed / n).toFixed(1)}%)` : '—'
const round = (value) => value === null ? '—' : (Math.round(value * 10) / 10).toString()

function markdownReport(manifest, results, summary, expert) {
  const measured = results.filter(({ case: item, state }) => item.group === 'main' && state === 'complete')
  const lines = [
    '# Отчёт о генерации MD Card', '',
    manifest.mode === 'mock'
      ? '**Офлайн-проверка сценария с подменой модели. Цифры в этом отчёте не характеризуют GigaChat.**'
      : '**Измерения HTTP-прогона тестовой учётной записи.**', '',
    `Модель в запросе — \`${manifest.model}\`. Версия сервера, указанная оператором, — \`${manifest.serverCodeVersion ?? 'не указана'}\`.`,
    `Завершено основных запусков — ${measured.length}. Всего запланировано основных — ${manifest.plan.filter(({ case: item }) => item.group === 'main').length}.`, '',
    '| Метрика основной выборки | Результат |', '|---|---:|',
    ...[
      ['Готовый сайт', 'success'], ['Готовый сайт с первой попытки', 'firstAttempt'],
      ['Требовалось исправление JSON', 'repairNeeded'], ['Отправлен запрос исправления', 'repairRequested'],
      ['Структура соответствует Zod', 'structural'], ['Разобран Markdown', 'parsed'], ['Round Trip', 'roundTrip'],
    ].map(([label, key]) => `| ${label} | ${displayRate(summary.main.rates[key])} |`), '',
    `Автоматические проверки фактов — ${summary.main.facts.passed} подтверждено, ${summary.main.facts.failed} не прошло, ${summary.main.facts.unavailable} недоступно. Экспертных пунктов — ${summary.main.facts.expert}.`, '',
    '| Измерение | n | Среднее | Медиана | Мин. | Макс. |', '|---|---:|---:|---:|---:|---:|',
    ...[
      ['Последний HTTP-запрос, мс','httpMs'], ['Все запросы с паузами очереди, мс','totalMs'], ['Обращения к модели, мс','modelMs'], ['Входные токены','tokensIn'],
      ['Выходные токены','tokensOut'], ['Токены из кэша','tokensPrecached'],
    ].map(([label, key]) => {
      const { n, mean, median, min, max } = summary.main[key]
      return `| ${label} | ${n} | ${round(mean)} | ${round(median)} | ${round(min)} | ${round(max)} |`
    }), '',
    'Проценты используют число запусков, для которых доступна соответствующая метрика. Пустое значение означает, что показатель не измерен. Время HTTP включает серверную обработку и сеть, без очереди клиента и чтения журнала. Полное активное время включает HTTP и паузы очереди, исключая ручные паузы между командами. По журналу время модели включает вызов адаптера. Автоматические проверки фактов ищут заданные поля и связи между значениями. Свободный текст, выводы о достоверности и визуальный стиль требуют экспертной проверки.', '',
    '| Проверки | Подтверждено | Не прошло | Недоступно |', '|---|---:|---:|---:|',
    ...[['Цены', 'prices'], ['Контакты', 'contacts'], ['Расписание', 'hours']].map(([label, key]) => {
      const result = summary.main[key]
      return `| ${label} | ${result.pass} | ${result.fail} | ${result.unavailable} |`
    }), '',
    '## Результаты по сценариям', '',
    '| Тест | Повтор | Группа | Статус | Попытки | Проверки прошли / не прошли | Сайт |',
    '|---|---:|---|---|---:|---:|---|',
    ...results.map((result) => {
      const { case: item, repetition, outcome, attempts, state, metrics, site } = result
      return `| ${mdCell(item.id + ' ' + item.title)} | ${repetition} | ${item.group === 'main' ? 'основная' : 'контроль'} | ${mdCell(outcome ?? state)} | ${attempts ?? '—'} | ${metrics.passed} / ${metrics.failed} | ${site.markdown ? `[Markdown](${site.markdown})` : '—'}${site.html ? ` · [HTML](${site.html})` : ''} |`
    }), '',
    '## Ошибки и пункты для проверки', '',
  ]
  for (const result of results) {
    const problems = [
      result.message, result.parseError, result.roundTripError, result.site.error,
      result.runId && result.journal?.status !== 'available' ? 'Журнал отсутствует или недоступен' : null,
      result.metadata.responseModel && result.metadata.responseModel.split(':')[0] !== result.model
        ? `Ответила другая модель — ${result.metadata.responseModel}` : null,
      ...(result.journal?.rows ?? []).flatMap((row) => row.stage === 'model'
        ? (row.diagnostics ?? []).map(({ code, message }) => `попытка ${row.attempt}: ${code} — ${message}`) : []),
      ...(result.diagnostics ?? []).map(({ code, message }) => `${code} — ${message}`),
      ...result.checks.filter(({ result }) => result === 'fail').map(({ label }) => `Проверка — ${label}`),
    ].filter(Boolean)
    if (problems.length) lines.push(`- ${result.case.id} / ${result.repetition} — ${problems.map(mdCell).join(' · ')}`)
  }
  if (results.some(({ visual }) => visual.length)) {
    lines.push('', '## Локальный предпросмотр', '')
    for (const result of results) {
      for (const view of result.visual) {
        const issues = [...view.pageErrors]
        if (view.actualSections !== view.expectedSections) issues.push('число секций отличается')
        if (view.horizontalOverflow) issues.push('горизонтальное переполнение')
        lines.push(`- ${result.id} — [${view.width}×${view.height}](${view.image})${issues.length ? `. ${issues.map(mdCell).join(' · ')}` : ''}`)
      }
    }
  }
  lines.push('', '## Экспертная оценка с помощью ИИ', '')
  if (expert?.ratings?.length) {
    for (const entry of expert.ratings) {
      lines.push(`### Тест ${entry.caseId}, повтор ${entry.repetition} — ${entry.scores.reduce((sum, score) => sum + score.value, 0)}/25`, '')
      for (const [index, score] of entry.scores.entries()) lines.push(`- ${EXPERT_CRITERIA[index]} — ${score.value}/5. ${mdCell(score.reason)}`)
      lines.push('')
    }
  } else {
    lines.push('Оценки появятся после изучения реальных документов. Критерии оцениваются от 1 до 5, максимум 25 за документ.', '')
    lines.push(...EXPERT_CRITERIA.map((label, index) => `${index + 1}. ${label}`))
  }
  lines.push('', '## Интерпретация', '')
  lines.push(manifest.mode === 'mock'
    ? 'Офлайн-прогон проверяет маршрут данных и обнаружение пропусков. Выводы о полноте, достоверности и качестве модели возможны после реального прогона.'
    : 'Результаты описывают эту выборку и конфигурацию. Отклонения в таблице следует сверить с Markdown и сырыми ответами. Статистическая значимость не оценивалась.')
  return lines.join('\n') + '\n'
}

function loadExpert(out, results, mode) {
  const path = join(out, 'expert.json')
  if (!existsSync(path)) return null
  const expert = readJson(path)
  if (mode !== 'live' || expert.method !== 'ai-assisted' || !Array.isArray(expert.ratings)) {
    throw new Error('Для expert.json нужен реальный прогон и method = ai-assisted')
  }
  const used = new Set()
  for (const entry of expert.ratings) {
    const key = `${entry.caseId}/${entry.repetition}`
    if (used.has(key) || !results.some((result) => result.case.id === entry.caseId &&
        result.repetition === entry.repetition && result.markdown && result.runId && entry.runId === result.runId) ||
        entry.scores?.length !== 5 || entry.scores.some(({ value, reason }) =>
          !Number.isInteger(value) || value < 1 || value > 5 || typeof reason !== 'string' || !reason.trim())) {
      throw new Error(`Некорректная экспертная оценка ${key}`)
    }
    used.add(key)
  }
  return expert
}

export async function writeReport(out) {
  const manifest = readJson(join(out, 'manifest.json'))
  const records = join(out, 'records')
  const files = existsSync(records) ? readdirSync(records).filter((name) => name.endsWith('.json')) : []
  const saved = new Map(files.map((file) => [file, readJson(join(records, file))]))
  const results = manifest.plan.flatMap(({ id }) => saved.has(`${id}.json`) ? [inspectSite(saved.get(`${id}.json`))] : [])
  mkdirSync(join(out, 'sites'), { recursive: true })
  let vite
  try {
    let exportHtml
    for (const result of results) {
      result.site = { markdown: null, html: null, error: null }
      if (!result.markdown) continue
      const stem = `sites/${result.id}`
      writeFileSync(join(out, stem + '.md'), result.markdown, { mode: 0o600 })
      result.site.markdown = stem + '.md'
      if (!result.metrics.success) continue
      try {
        if (!vite) vite = await createServer({ server: { middlewareMode: true, ws: false } })
        exportHtml ??= (await vite.ssrLoadModule('/src/lib/exportHtml.tsx')).exportHtml
        const { html } = exportHtml(result.document, resolveTheme(result.document))
        writeFileSync(join(out, stem + '.html'), html, { mode: 0o600 })
        result.site.html = stem + '.html'
      } catch (error) {
        result.site.error = `Экспорт HTML: ${error.message}`
      }
    }
  } finally {
    await vite?.close()
  }
  const completed = results.filter(({ state }) => state === 'complete')
  const main = completed.filter(({ case: item }) => item.group === 'main')
  const controls = completed.filter(({ case: item }) => item.group === 'control')
  const byCase = Object.fromEntries([...new Set(main.map(({ case: item }) => item.id))].map((id) =>
    [id, aggregate(main.filter(({ case: item }) => item.id === id))]))
  const summary = { main: aggregate(main), controls: aggregate(controls), byCase }
  const visualPath = join(out, 'visual.json')
  const visual = existsSync(visualPath) ? readJson(visualPath) : []
  for (const result of results) result.visual = visual.filter(({ id, runId }) => id === result.id && runId === result.runId)
  const expert = loadExpert(out, results, manifest.mode)
  saveJson(join(out, 'results.json'), { manifest, summary, results })
  const rows = results.map((result) => ({
    case_id: result.case.id, repetition: result.repetition, group: result.case.group, mode: manifest.mode,
    state: result.state, outcome: result.outcome, model: result.model, run_id: result.runId,
    attempts: result.attempts, http_ms: result.elapsedMs, total_ms: result.totalElapsedMs, model_ms: result.metadata.modelLatencyMs,
    tokens_in: result.metadata.tokensIn, tokens_out: result.metadata.tokensOut, tokens_precached: result.metadata.tokensPrecached,
    errors: result.metadata.errors, warnings: result.metadata.warnings,
    local_errors: result.diagnostics?.filter(({ severity }) => severity === 'error').length ?? null,
    local_warnings: result.diagnostics?.filter(({ severity }) => severity === 'warning').length ?? null,
    ...result.metrics,
  }))
  const columns = ['case_id','repetition','group','mode','state','outcome','model','run_id','attempts','http_ms','total_ms','model_ms','tokens_in',
    'tokens_out','tokens_precached','errors','warnings','local_errors','local_warnings','success','firstAttempt','repairNeeded','repairRequested',
    'structural','parsed','roundTrip','passed','failed','unavailable','expert']
  writeFileSync(join(out, 'summary.csv'), csv(rows, columns), { mode: 0o600 })
  writeFileSync(join(out, 'report.md'), markdownReport(manifest, results, summary, expert), { mode: 0o600 })
  return results
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  try {
    const { values } = parseArgs({ options: { out: { type: 'string', default: DEFAULT_OUT } } })
    const out = resolve(values.out)
    const results = await writeReport(out)
    console.log(`Отчёт ${join(out, 'report.md')}, записей: ${results.length}`)
  } catch (error) {
    console.error(`Отчёт: ${error.message}`)
    process.exitCode = 1
  }
}
