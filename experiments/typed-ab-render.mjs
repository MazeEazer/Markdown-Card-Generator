// Рендер итоговых документов A/B тем же React-рендером, что предпросмотр,
// экспорт и публикация. Запуск: node experiments/typed-ab-render.mjs [--out DIR]
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { parseArgs } from 'node:util'
import { createServer } from 'vite'

const { values } = parseArgs({
  options: { out: { type: 'string', default: 'experiments/results/typed-headings-ab-2026-12-08' } },
})
const out = resolve(values.out)
if (!existsSync(out)) throw new Error(`Нет каталога результатов: ${out}`)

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
  mkdirSync(join(out, 'sites'), { recursive: true })
  const metrics = []
  const files = readdirSync(out).filter((name) => name.endsWith('.json') && name.includes('__')).sort()
  for (const file of files) {
    const run = JSON.parse(readFileSync(join(out, file), 'utf8'))
    const arm = run.arm ?? run.config?.id
    const caseId = run.case?.id
    const document = run.document
    if (!arm || !caseId || !document) {
      metrics.push({ file, arm, case: caseId, ok: false, error: 'Нет документа' })
      continue
    }
    try {
      const html = exportHtml(document, resolveTheme(document)).html
      writeFileSync(join(out, 'sites', `${arm}-${caseId}.html`), html)
      const text = stripHtml(html)
      const sections = document.sections ?? []
      const normalize = (value) => (value ?? '').toLowerCase().replace(/ё/g, 'е')
      const plain = normalize(text)
      const contacts = document.contacts ?? {}
      const signals = {
        phone: Boolean(document.phone && plain.includes(normalize(document.phone).replace(/\s+/g, ' ').slice(0, 6))),
        email: Boolean(contacts.email && plain.includes(normalize(contacts.email))),
        telegram: Boolean(contacts.telegram && plain.includes(normalize(contacts.telegram))),
        whatsapp: Boolean(contacts.whatsapp && plain.includes(normalize(contacts.whatsapp).slice(0, 6))),
        address: Boolean(document.address && plain.includes(normalize(document.address).split(',')[0].slice(0, 8))),
        city: Boolean(document.city && plain.includes(normalize(document.city))),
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
        file,
        arm,
        case: caseId,
        ok: true,
        outcome: run.outcome,
        htmlChars: html.length,
        textChars: text.length,
        sectionTypes: sections.map((section) => section.type),
        serviceCount: sections.filter((s) => s.type === 'services').reduce((n, s) => n + (s.items?.length ?? 0), 0),
        cardCount: sections.filter((s) => s.type === 'cards').reduce((n, s) => n + (s.items?.length ?? 0), 0),
        reviewCount: sections.filter((s) => s.type === 'reviews').reduce((n, s) => n + (s.items?.length ?? 0), 0),
        amenityCount: sections.filter((s) => s.type === 'amenities').reduce((n, s) => n + (s.items?.length ?? 0), 0),
        hoursLines: sections.filter((s) => s.type === 'hours').reduce((n, s) => n + (s.lines?.length ?? 0), 0),
        emptySections: empty,
        duplicateTitles: duplicates,
        placeholder: /из описания|null|undefined|placeholder|заглушк/i.test(text),
        signals,
        htmlHasDoctype: /^<!DOCTYPE html>/i.test(html.trimStart()),
        htmlHasHoursScript: /<script>[\s\S]*?</.test(html),
      })
    } catch (error) {
      metrics.push({ file, arm, case: caseId, ok: false, error: error instanceof Error ? error.message : String(error) })
    }
  }
  writeFileSync(join(out, 'html-metrics.json'), JSON.stringify(metrics, null, 2) + '\n')
  console.log(`HTML: ${metrics.filter((item) => item.ok).length}/${metrics.length}. Файлы: ${join(out, 'sites')}`)
  for (const item of metrics) {
    console.log(item.ok
      ? `${item.arm}/${item.case} ${item.outcome} html=${item.htmlChars} text=${item.textChars} sections=${item.sectionTypes.join(',')} empty=${item.emptySections.join(',') || '-'} placeholder=${item.placeholder}`
      : `${item.arm}/${item.case} ERROR ${item.error}`)
  }
} finally {
  await server.close()
}
