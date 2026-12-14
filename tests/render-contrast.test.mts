import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createServer } from 'vite'
import { compositeColor, contrast } from '../src/document/domain/color.ts'
import { resolveTheme } from '../src/lib/themeEngine.ts'
import type { ThemeName } from '../src/document/schema/header.ts'

const themes: ThemeName[] = ['glass', 'minimal', 'noir', 'vercel']
const accents = ['auto', '#fff', '#111', '#f4ef37', '#ff0055', '#193fff']
const themeData = { name: 'Пробный сайт', sections: [] }

test('контраст палитры учитывает последовательное наложение прозрачных слоёв', () => {
  assert.equal(compositeColor('#000', 'rgba(255,255,255,0.5)'), '#808080')
  assert.equal(compositeColor('#fff', '#0008', 'rgba(255,255,255,0.15)'), '#8b8b8b')
  for (const theme of themes) for (const accent of accents) {
    const colors = resolveTheme({ ...themeData, accent }, theme).colors
    const baseSurfaces = [colors.background, compositeColor(colors.background, colors.surface)]
    if (theme === 'glass') baseSurfaces.push(compositeColor(colors.background, colors.accentLight + '44'))
    if (theme === 'noir') baseSurfaces.push(compositeColor(colors.background, colors.accent + '15', colors.accentDark + '20'))
    for (const base of baseSurfaces) for (const tint of ['', '0f', '18', '22']) {
      const surface = tint ? compositeColor(base, colors.accent + tint) : base
      for (const color of [colors.accentText, colors.textMuted, colors.text]) {
        assert(contrast(color, surface) >= 4.5, `${theme}/${accent}: ${color} на ${surface}`)
      }
    }
    assert(contrast(colors.textOnAccent, colors.accent) >= 4.5)
  }
})

test('экспорт сохраняет тарифы, Markdown-ссылки, заголовки и доступные состояния расписания', async (t) => {
  const vite = await createServer({ server: { middlewareMode: true, ws: false }, envDir: false })
  t.after(() => vite.close())
  const { exportHtml } = await vite.ssrLoadModule('/src/lib/exportHtml.tsx')
  for (const theme of themes) for (const accent of accents) {
    const document = { ...themeData, title: 'Публичный заголовок', accent, sections: [
      { type: 'text', title: 'Условия', content: '[Правила](https://example.org)\n\nТолько с крышкой.' },
      { type: 'services', title: 'Услуги', items: [{ title: 'Прокат', price: '550 ₽ за сутки', description: 'На двоих' }] },
      { type: 'hours', title: 'Часы', lines: ['пн: 09:00–18:00', 'вс: выходной', 'В другие дни приёма нет.'] },
    ] }
    const resolved = resolveTheme({ ...themeData, accent }, theme)
    const { html } = exportHtml(document, resolved)
    for (const word of ['Публичный заголовок','550 ₽ за сутки','На двоих', 'https://example.org','Только с крышкой.', 'В другие дни приёма нет.']) assert(html.includes(word))
    const machineHours = html.match(/data-md-hours="([^"]+)"/)?.[1]
    assert(machineHours?.includes('18:00'))
    assert(!machineHours.includes('В другие дни приёма нет.'))
    assert(html.includes(`data-open-color="${resolved.colors.accentText}"`))
    assert(html.includes(`data-closed-color="${resolved.colors.textMuted}"`))
    assert(html.includes(`--md-content-accent:${resolved.colors.accentText}`))
  }
})
