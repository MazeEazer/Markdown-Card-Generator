import { mkdirSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { parseArgs } from 'node:util'
import { DEFAULT_OUT, readJson, saveJson, writeReport } from './evaluate.mjs'

try {
  const { values } = parseArgs({ options: {
    out: { type: 'string', default: DEFAULT_OUT }, case: { type: 'string' },
  } })
  const out = resolve(values.out)
  const { results } = readJson(join(out, 'results.json'))
  const sites = results.filter((result) => result.site.html && (!values.case || values.case === result.case.id))
  if (!sites.length) throw new Error('В отчёте нет подходящих HTML-сайтов')
  const module = process.env.EXP_PLAYWRIGHT_MODULE
  const { chromium } = await import(module ? pathToFileURL(resolve(module)).href : 'playwright').catch(() => {
    throw new Error('Для скриншотов нужен локальный Playwright. См. experiments/README.md')
  })
  const browser = await chromium.launch({
    executablePath: process.env.EXP_CHROMIUM_PATH,
    headless: true,
    args: ['--disable-background-networking', '--host-resolver-rules=MAP * ~NOTFOUND'],
  })
  const output = join(out, 'screenshots')
  mkdirSync(output, { recursive: true })
  const visualPath = join(out, 'visual.json')
  let previous = []
  try { previous = readJson(visualPath) } catch (error) { if (error.code !== 'ENOENT') throw error }
  const views = previous.filter(({ id }) => !sites.some((site) => site.id === id))
  try {
    for (const site of sites) {
      for (const viewport of [{ width: 1440, height: 900 }, { width: 390, height: 844 }]) {
        const context = await browser.newContext({ viewport, serviceWorkers: 'block' })
        try {
          await context.route('**/*', (route) =>
            /^(file|data|blob|about):/.test(route.request().url()) ? route.continue() : route.abort())
          const page = await context.newPage()
          const pageErrors = []
          page.on('pageerror', (error) => pageErrors.push(error.message))
          await page.goto(pathToFileURL(join(out, site.site.html)).href)
          const pageSize = await page.evaluate(() => {
            const theme = document.querySelector('.md-site > div')
            return {
              actualSections: document.querySelectorAll('.md-site section').length,
              horizontalOverflow: document.documentElement.scrollWidth > innerWidth ||
                (theme ? theme.scrollWidth > theme.clientWidth + 1 : false),
            }
          })
          const image = `screenshots/${site.id}-${viewport.width}.png`
          await page.screenshot({ path: join(out, image), fullPage: true, animations: 'disabled' })
          views.push({
            id: site.id, runId: site.runId, ...viewport, image, pageErrors, ...pageSize,
            expectedSections: site.card.sections.length,
          })
          saveJson(visualPath, views)
        } finally {
          await context.close()
        }
      }
    }
  } finally {
    await browser.close()
  }
  await writeReport(out)
  console.log(`Скриншотов: ${sites.length * 2}. Проверки: ${visualPath}`)
} catch (error) {
  console.error(`Предпросмотр: ${error.message}`)
  process.exitCode = 1
}
