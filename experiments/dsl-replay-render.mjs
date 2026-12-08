// Рендер повторов сохранённых ответов тем же React-рендером, что предпросмотр,
// экспорт и публикация. Запуск: node experiments/dsl-replay-render.mjs [--out DIR]
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { parseArgs } from 'node:util'
import { createServer } from 'vite'

const { values } = parseArgs({
  options: { out: { type: 'string', default: 'experiments/results/typed-headings-ab-2026-12-08' } },
})
const replayDir = join(resolve(values.out), 'replay')
if (!existsSync(replayDir)) throw new Error(`Нет каталога повторов: ${replayDir}`)

function stripHtml(html) {
  return html
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/\s+/g, ' ')
    .trim()
}

const server = await createServer({
  configFile: 'vite.config.ts',
  server: { middlewareMode: true },
  appType: 'custom',
  logLevel: 'error',
})
try {
  const { exportHtml } = await server.ssrLoadModule('/src/lib/exportHtml.tsx')
  const { resolveTheme } = await server.ssrLoadModule('/src/lib/themeEngine.ts')
  mkdirSync(join(replayDir, 'sites'), { recursive: true })
  const metrics = []
  const files = readdirSync(replayDir).filter((name) => /^replay__.+\.json$/.test(name)).sort()
  for (const file of files) {
    const run = JSON.parse(readFileSync(join(replayDir, file), 'utf8'))
    const caseId = run.case.id
    try {
      const html = exportHtml(run.document, resolveTheme(run.document)).html
      writeFileSync(join(replayDir, 'sites', `replay-${caseId}.html`), html)
      const text = stripHtml(html)
      const sections = run.document.sections ?? []
      const plain = text.toLowerCase().replace(/ё/g, 'е')
      const contacts = run.document.contacts ?? {}
      const signals = {
        phone: Boolean(run.document.phone && plain.includes(run.document.phone.toLowerCase().replace(/\s+/g, ' ').slice(0, 6))),
        email: Boolean(contacts.email && plain.includes(contacts.email.toLowerCase())),
        telegram: Boolean(contacts.telegram && plain.includes(contacts.telegram.toLowerCase())),
        whatsapp: Boolean(contacts.whatsapp && plain.includes(contacts.whatsapp.toLowerCase().slice(0, 6))),
        address: Boolean(run.document.address && plain.includes(run.document.address.toLowerCase().split(',')[0].slice(0, 8))),
        city: Boolean(run.document.city && plain.includes(run.document.city.toLowerCase())),
        hours: sections.some((section) => section.type === 'hours') && plain.includes('расписание'),
      }
      const empty = sections.filter((section) => {
        if (section.type === 'text') return !section.content?.trim()
        if (section.type === 'table') return !section.headers?.length
        if (section.type === 'hours') return !section.lines?.length
        if (section.type === 'map' || section.type === 'contacts') return false
        return !section.items?.length
      }).map((section) => section.type)
      const titles = sections.map((section) => section.title).filter(Boolean)
      const duplicates = [...new Set(titles.filter((title, index) => titles.indexOf(title) !== index))]
      metrics.push({
        case: caseId,
        ok: true,
        outcome: run.outcome,
        htmlChars: html.length,
        textChars: text.length,
        sectionTypes: sections.map((section) => section.type),
        serviceCount: sections.filter((s) => s.type === 'services').reduce((n, s) => n + (s.items?.length ?? 0), 0),
        amenityCount: sections.filter((s) => s.type === 'amenities').reduce((n, s) => n + (s.items?.length ?? 0), 0),
        hoursLines: sections.filter((s) => s.type === 'hours').reduce((n, s) => n + (s.lines?.length ?? 0), 0),
        emptySections: empty,
        duplicateTitles: duplicates,
        placeholder: /из описания|null|undefined|placeholder|заглушк/i.test(text),
        signals,
        htmlHasDoctype: /^<!DOCTYPE html>/i.test(html.trimStart()),
      })
    } catch (error) {
      metrics.push({ case: caseId, ok: false, error: error instanceof Error ? error.message : String(error) })
    }
  }
  writeFileSync(join(replayDir, 'html-metrics.json'), JSON.stringify(metrics, null, 2) + '\n')
  console.log(`HTML: ${metrics.filter((item) => item.ok).length}/${metrics.length}`)
  for (const item of metrics) {
    console.log(item.ok
      ? `${item.case} ${item.outcome} html=${item.htmlChars} text=${item.textChars} sections=${item.sectionTypes.join(',')} empty=${item.emptySections.join(',') || '-'} signals=${Object.entries(item.signals).filter(([, value]) => value).map(([key]) => key).join(',')}`
      : `${item.case} ERROR ${item.error}`)
  }
} finally {
  await server.close()
}
