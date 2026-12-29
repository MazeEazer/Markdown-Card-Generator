import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { createServer } from 'vite'
import { compositeColor, contrast } from '../src/document/domain/color.ts'
import { parseHoursLine, parseTime } from '../src/document/domain/hours.ts'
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

test('составная строка расписания из design-long выводится целиком и не попадает в структурированные часы', async (t) => {
  const compound = 'Пн: закрыто. Вс: только занятия по записи'
  assert.equal(parseHoursLine(compound).ok, false)
  for (const status of ['выходной', 'выходной день', 'выходн.', 'закрыто.', 'не работаем', 'нерабочий день']) {
    assert.equal(parseTime(status), 'closed', status)
  }
  const vite = await createServer({ server: { middlewareMode: true, ws: false }, envDir: false })
  t.after(() => vite.close())
  const { exportHtml } = await vite.ssrLoadModule('/src/lib/exportHtml.tsx')
  const document = { ...themeData, sections: [{ type: 'hours' as const, title: 'График', lines: [compound, 'сб: 10–18'] }] }
  const { html } = exportHtml(document, resolveTheme(document))
  assert(html.includes(compound))
  const json = JSON.parse(/<script type="application\/ld\+json">([^<]+)<\/script>/.exec(html)![1])
  assert.deepEqual(json.openingHoursSpecification.map(({ dayOfWeek }: { dayOfWeek: string[] }) => dayOfWeek), [['https://schema.org/Saturday']])
})

test('контакты выводятся явно и сохраняют ссылки независимо от других блоков во всех темах', async (t) => {
  const vite = await createServer({ server: { middlewareMode: true, ws: false }, envDir: false })
  t.after(() => vite.close())
  const { exportHtml } = await vite.ssrLoadModule('/src/lib/exportHtml.tsx')
  for (const theme of themes) {
    const render = (data: Parameters<typeof resolveTheme>[0]) => exportHtml(data, resolveTheme(data, theme)).html
    const noContacts = render({ ...themeData, sections: [{ type: 'services', title: 'Услуги', items: [{ title: 'Лепка' }] }] })
    assert.doesNotMatch(noContacts.slice(noContacts.indexOf('<body')), /Контакты<\/h2>|md-contact-bar/)
    const explicit = render({ ...themeData, sections: [
      { type: 'map', title: 'Адрес', address: 'Ижевск, ул. Примерная, 17' },
      { type: 'text', title: 'Связь', content: 'Пишите на site@example.org.' },
      { type: 'contacts', title: 'Контакты', phone: '+7 900 123-45-67', telegram: 'site_demo', email: 'site@example.org' },
    ] })
    const body = explicit.split('<body class="md-export">')[1]
    assert.equal(body.match(/Ижевск, ул\. Примерная, 17(?=<)/g)?.length, 1)
    assert.equal(body.match(/href="mailto:site@example.org"/g)?.length, 2)
    assert.match(body, /Контакты<\/h2>/)
    const panel = body.slice(body.indexOf('class="md-contact-bar"'))
    assert.match(panel, /tel:\+79001234567.*https:\/\/t.me\/site_demo/s)
  }
})

test('предпросмотр и экспорт всех тем показывают самостоятельные карты, аватары и отзывы', async (t) => {
  const vite = await createServer({ server: { middlewareMode: true, ws: false }, envDir: false })
  t.after(() => vite.close())
  const { PreviewPane } = await vite.ssrLoadModule('/src/components/PreviewPane.tsx')
  const { exportHtml } = await vite.ssrLoadModule('/src/lib/exportHtml.tsx')
  type Document = NonNullable<Parameters<typeof resolveTheme>[0]>
  const document: Document = {
    name: 'Сыроварня «Роса»',
    sections: [
      { type: 'map', title: 'Как добраться', address: 'Киров, ул. Садовая, 7' },
      { type: 'map', title: 'Вторая точка', address: 'Пермь, ул. Садовая, 7' },
      { type: 'reviews', title: 'Отзывы', items: [{ text: '"Очень вкусно"' }, { text: '«Вернусь»' }, { text: 'Спасибо!\n\nПриду ещё.' }] },
    ],
  }
  for (const theme of themes) {
    const resolved = resolveTheme(document, theme)
    const preview = (data: Document) => renderToStaticMarkup(createElement(PreviewPane, { data, resolved }))
    const exported = (data: Document) => exportHtml(data, resolved).html
    for (const render of [preview, exported]) {
      const html = render(document)
      assert.match(html, /Вторая точка<\/h2>/, theme)
      assert.match(html, /Как добраться<\/h2>/, theme)
      assert.equal(html.match(/<iframe\b/g)?.length, 2, theme)
      assert.match(html, /class="flex shrink-0 items-center justify-center font-bold"[^>]*>СР</, theme)
      assert.match(html, /<blockquote[^>]*><p[^>]*>&quot;Очень вкусно&quot;<\/p><\/blockquote>/, theme)
      assert.match(html, /<blockquote[^>]*><p[^>]*>«Вернусь»<\/p><\/blockquote>/, theme)
      assert.match(html, /<blockquote[^>]*><p[^>]*>Спасибо!<\/p><p[^>]*>Приду ещё\.<\/p><\/blockquote>/, theme)

      const withPhoto = render({ ...document, avatar: 'https://example.org/avatar.png' })
      assert.match(withPhoto, /<img[^>]*class="shrink-0 object-cover"/, theme)
      const addressOnly = render({ ...document, sections: [{ type: 'text', title: 'Адрес', content: 'Киров, ул. Садовая, 7' }] })
      assert.doesNotMatch(addressOnly, /<iframe\b/, theme)
      assert.match(addressOnly, /Киров, ул\. Садовая, 7/, theme)
    }
  }
})

test('уточнения удобств сохраняют смысл и совпадают в видимом HTML и JSON-LD', async (t) => {
  const vite = await createServer({ server: { middlewareMode: true, ws: false }, envDir: false })
  t.after(() => vite.close())
  const { exportHtml } = await vite.ssrLoadModule('/src/lib/exportHtml.tsx')
  const document = { ...themeData, sections: [{ type: 'amenities' as const, title: 'Удобства', items: [
    { key: 'pets', text: 'Можно с собакой' },
    { key: 'kids', text: 'Для детей от 6 лет' },
    { key: 'parking', text: 'Только по выходным' },
    { key: 'highchair' }, { key: 'high_chairs', text: 'Два' },
    { key: 'locker_room' }, { key: 'waiting_area' }, { key: 'card_payment' },
    { key: 'helmet', text: 'Бесплатно вместе с велосипедом' },
    { key: 'cloakroom' }, { key: 'power_outlets' }, { key: 'online_lessons' },
    { key: 'installment', text: 'На курсы' }, { key: 'dog-friendly', text: 'Только по договорённости' },
  ] }] }
  const { html } = exportHtml(document, resolveTheme(document))
  assert(!html.includes('Можно с животными'))
  assert(!html.includes('Можно с детьми'))
  const json = JSON.parse(/<script type="application\/ld\+json">([^<]+)<\/script>/.exec(html)![1])
  const names = [
    'Посещение с животными — Можно с собакой', 'Посещение с детьми — Для детей от 6 лет', 'Парковка — Только по выходным',
    'Детские стульчики', 'Детские стульчики — Два', 'Раздевалка', 'Зона ожидания', 'Оплата картой',
    'Шлем — Бесплатно вместе с велосипедом',
    'Гардероб', 'Розетки', 'Онлайн-занятия', 'Рассрочка — На курсы', 'Посещение с собакой — Только по договорённости',
  ]
  assert.deepEqual(json.amenityFeature.map(({ name }: { name: string }) => name), names)
  const body = html.split('<body class="md-export">')[1].replace(/<[^>]+>/g, '')
  for (const name of names) assert(body.includes(name), name)
})


test('JSON-LD сохраняет текстовое уточнение удобства, а видимый HTML не меняется', async (t) => {
  const vite = await createServer({ server: { middlewareMode: true, ws: false }, envDir: false })
  t.after(() => vite.close())
  const { exportHtml } = await vite.ssrLoadModule('/src/lib/exportHtml.tsx')
  const document = { ...themeData, sections: [{ type: 'amenities' as const, title: 'Удобства', items: [
    { key: 'parking' },
    { key: 'wifi', text: 'нет' },
    { key: 'terrace', text: 'только летом' },
    { key: 'locker_room', text: '   ' },
  ] }] }
  const { html } = exportHtml(document, resolveTheme(document))
  const json = JSON.parse(/<script type="application\/ld\+json">([^<]+)<\/script>/.exec(html)![1])
  const features = [
    { name: 'Парковка', value: true },
    { name: 'Wi-Fi — нет', value: 'нет' },
    { name: 'Веранда — только летом', value: 'только летом' },
    { name: 'Раздевалка', value: true },
  ]
  assert.deepEqual(json.amenityFeature.map(({ name, value }: { name: string; value: unknown }) => ({ name, value })), features)
  const body = html.split('<body class="md-export">')[1].replace(/<[^>]+>/g, '')
  for (const { name } of features) assert(body.includes(name), name)
  assert(!body.includes('Раздевалка —'))
})

test('шапка сохраняет введённый подзаголовок, JSON-LD берёт адрес карты целиком', async (t) => {
  const vite = await createServer({ server: { middlewareMode: true, ws: false }, envDir: false })
  t.after(() => vite.close())
  const { exportHtml } = await vite.ssrLoadModule('/src/lib/exportHtml.tsx')
  for (const theme of themes) {
    const data = { ...themeData, title: 'Семейные портреты', sections: [
      { type: 'map' as const, title: 'Студия', address: 'Самара, ул. Мира, 15' },
    ] }
    const { html } = exportHtml(data, resolveTheme(data, theme))
    const header = html.match(/<header\b[^>]*>(.*?)<\/header>/s)?.[1] ?? ''
    assert.match(header, /Семейные портреты/)
    assert.doesNotMatch(header, /фотограф|Самара/i)
    const structured = JSON.parse(/<script type="application\/ld\+json">([^<]+)<\/script>/.exec(html)![1])
    assert.equal(structured['@type'], 'LocalBusiness')
    assert.equal(structured.address, 'Самара, ул. Мира, 15')
  }
})

test('обычная GFM-таблица сохраняет заголовки, форматирование и ячейки в предпросмотре и HTML', async (t) => {
  const vite = await createServer({ server: { middlewareMode: true, ws: false }, envDir: false })
  t.after(() => vite.close())
  const { PreviewPane } = await vite.ssrLoadModule('/src/components/PreviewPane.tsx')
  const { exportHtml } = await vite.ssrLoadModule('/src/lib/exportHtml.tsx')
  const data = {
    ...themeData,
    sections: [{
      type: 'text' as const,
      title: 'Меню',
      content: '| Блюдо | Порция | Цена |\n| --- | ---: | ---: |\n| **Средиземноморский салат** | 270 г | 540 ₽ за порцию |',
    }],
  }
  for (const theme of themes) {
    const resolved = resolveTheme(data, theme)
    const preview = renderToStaticMarkup(createElement(PreviewPane, { data, resolved }))
    const { html } = exportHtml(data, resolved)
    const table = (source: string) => source.match(/<div class="md-markdown-table-scroll"[^>]*><table>[\s\S]*?<\/table><\/div>/)?.[0]
    const markup = table(preview)
    assert(markup)
    assert.equal(table(html), markup)
    assert.match(markup, /role="region" aria-label="Таблица" tabindex="0"/)
    assert.match(markup, /<th[^>]*>Порция<\/th>/)
    assert.match(markup, /<strong>Средиземноморский салат<\/strong>/)
    assert.match(markup, /<td[^>]*>270 г<\/td>\s*<td[^>]*>540 ₽ за порцию<\/td>/)
  }
})

test('звёзды и иконки используют читаемый акцент во всех темах, экспорт сохраняет русское имя', async (t) => {
  const vite = await createServer({ server: { middlewareMode: true, ws: false }, envDir: false })
  t.after(() => vite.close())
  const { exportHtml } = await vite.ssrLoadModule('/src/lib/exportHtml.tsx')
  const { PreviewPane } = await vite.ssrLoadModule('/src/components/PreviewPane.tsx')
  const { documentToMarkdown, exportFilename } = await vite.ssrLoadModule('/src/lib/documentMarkdown.ts')
  for (const theme of themes) for (const accent of ['#0a0a0a', '#fffafa']) {
    const data = {
      name: 'Литера — Кострома', accent, sections: [
        { type: 'contacts' as const, title: 'Контакты', phone: '+7 900 123-45-67' },
        { type: 'reviews' as const, title: 'Отзывы', items: [{ text: 'Чёткая печать.', author: 'Нина', rating: '4' }] },
        { type: 'amenities' as const, title: 'Удобства', items: [{ key: 'wifi' }] },
      ],
    }
    const resolved = resolveTheme(data, theme)
    const { colors } = resolved
    const { html, filename } = exportHtml(data, resolved)
    const preview = renderToStaticMarkup(createElement(PreviewPane, { data, resolved }))
    for (const markup of [html, preview]) {
      assert(markup.includes(`color:${colors.accentText}">★`))
      assert(markup.includes(`color:${colors.accentText}">☆`))
      assert(markup.includes(`stroke="${colors.accentText}"`))
    }
    assert.equal(filename, 'card-литера-кострома.html')
    assert.equal(exportFilename(data.name, 'md'), 'card-литера-кострома.md')
    assert.match(documentToMarkdown(data), /Чёткая печать/)
    assert.equal(data.accent, accent)
  }
})

test('пустая секция удобств не оставляет заголовок в предпросмотре и HTML', async (t) => {
  const vite = await createServer({ server: { middlewareMode: true, ws: false }, envDir: false })
  t.after(() => vite.close())
  const { exportHtml } = await vite.ssrLoadModule('/src/lib/exportHtml.tsx')
  const { PreviewPane } = await vite.ssrLoadModule('/src/components/PreviewPane.tsx')
  const document = { ...themeData, sections: [
    { type: 'amenities' as const, title: 'Пустая секция удобств', items: [] },
    { type: 'text' as const, title: 'Контрольный раздел', content: 'Публичный текст.' },
  ] }
  for (const theme of themes) {
    const resolved = resolveTheme(document, theme)
    const preview = renderToStaticMarkup(createElement(PreviewPane, { data: document, resolved }))
    for (const html of [preview, exportHtml(document, resolved).html]) {
      assert(!html.includes('Пустая секция удобств'), theme)
      assert(html.includes('Контрольный раздел'), theme)
    }
  }
})
