// Рендер итоговых документов финального живого прогона тем же React-рендером,
// что предпросмотр, экспорт и публикация.
// Запуск: node experiments/final-live-render.mjs
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { createServer } from 'vite'

const out = process.env.OUT ?? 'experiments/results/final-live-2026-12-08'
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
  const files = readdirSync(join(out, 'cases')).filter((name) => name.endsWith('.json')).sort()
  for (const file of files) {
    const run = JSON.parse(readFileSync(join(out, 'cases', file), 'utf8'))
    const caseId = run.case.id
    try {
      const html = exportHtml(run.document, resolveTheme(run.document)).html
      writeFileSync(join(out, 'sites', `${caseId}.html`), html)
      const text = stripHtml(html)
      const plain = text.toLowerCase().replace(/ё/g, 'е')
      const sections = run.document.sections ?? []
      const contacts = run.document.contacts ?? {}
      const signals = {
        name: plain.includes(String(run.document.name).toLowerCase().replace(/ё/g, 'е')),
        phone: Boolean(run.document.phone && plain.includes(run.document.phone.toLowerCase().slice(0, 6))),
        email: Boolean(contacts.email && plain.includes(contacts.email.toLowerCase())),
        telegram: Boolean(contacts.telegram && plain.includes(contacts.telegram.toLowerCase().replace('@', '').slice(0, 6))),
        whatsapp: Boolean(contacts.whatsapp && plain.includes(contacts.whatsapp.toLowerCase().slice(0, 6))),
        address: Boolean(run.document.address && plain.includes(run.document.address.toLowerCase().split(',')[0].slice(0, 8))),
        city: Boolean(run.document.city && plain.includes(run.document.city.toLowerCase())),
        hours: sections.some((section) => section.type === 'hours') && plain.includes('расписание'),
        map: sections.some((section) => section.type === 'map') && html.includes('yandex'),
        contactsBlock: sections.some((section) => section.type === 'contacts'),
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
        theme: run.document.theme ?? 'auto',
        sectionTypes: sections.map((section) => section.type),
        serviceCount: sections.filter((s) => s.type === 'services').reduce((n, s) => n + (s.items?.length ?? 0), 0),
        amenityCount: sections.filter((s) => s.type === 'amenities').reduce((n, s) => n + (s.items?.length ?? 0), 0),
        cardCount: sections.filter((s) => s.type === 'cards').reduce((n, s) => n + (s.items?.length ?? 0), 0),
        reviewCount: sections.filter((s) => s.type === 'reviews').reduce((n, s) => n + (s.items?.length ?? 0), 0),
        hoursLines: sections.filter((s) => s.type === 'hours').reduce((n, s) => n + (s.lines?.length ?? 0), 0),
        emptySections: empty,
        duplicateTitles: duplicates,
        placeholder: /из описания|null|undefined|placeholder|заглушк/i.test(text),
        signals,
        htmlHasDoctype: /^<!DOCTYPE html>/i.test(html.trimStart()),
        htmlHasViewport: html.includes('name="viewport"'),
        htmlHasLang: html.includes('<html lang="ru">'),
      })
    } catch (error) {
      metrics.push({ case: caseId, ok: false, error: error instanceof Error ? error.message : String(error) })
    }
  }
  writeFileSync(join(out, 'html-metrics.json'), JSON.stringify(metrics, null, 2) + '\n')
  console.log(`HTML: ${metrics.filter((item) => item.ok).length}/${metrics.length}`)
  for (const item of metrics) {
    console.log(item.ok
      ? `${item.case} ${item.outcome} theme=${item.theme} html=${item.htmlChars} text=${item.textChars} sections=${item.sectionTypes.join(',')} empty=${item.emptySections.join(',') || '-'} dup=${item.duplicateTitles.join(',') || '-'} signals=${Object.entries(item.signals).filter(([, v]) => v).map(([k]) => k).join(',')}`
      : `${item.case} ERROR ${item.error}`)
  }
} finally {
  await server.close()
}
