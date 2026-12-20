import assert from 'node:assert/strict'
import { test } from 'node:test'
import { stringify } from 'yaml'
import { createServer } from 'vite'
import { convertStoredDsl } from '../scripts/legacy/siteDsl.ts'
import { parseDsl } from '../src/document/dsl.ts'
import { generateSite } from '../src/document/generation/generate.ts'
import { DSL_EXAMPLE } from '../src/document/generation/prompt.ts'

const header = ':::header\n# Ателье\n:::\n\n'

async function generate(description: string, text: string) {
  return await generateSite({
    description, model: 'GigaChat-3-Ultra', deadlineMs: 10_000,
    askGigaChat: async () => ({ text, finishReason: 'stop' }),
  })
}

test('миграция YAML сохраняет все 11 типов в Markdown DSL', () => {
  const { sections, ...site } = parseDsl(DSL_EXAMPLE).document
  const rest = sections.filter(({ type }) => type !== 'contacts' && type !== 'map')
  const block = (name: string, fields: object) => `:::${name}\n${stringify(fields, { lineWidth: 0 }).trimEnd()}\n:::`
  const yaml = [block('header', { ...site, city: 'Самара', address: 'ул. Мира, 15', phone: '+79000000000' }),
    ...rest.map(({ type, ...fields }) => block(type, fields)), block('map', { title: 'Как добраться' }),
    block('contacts', { title: 'Контакты' })].join('\n\n')
  assert.deepEqual(parseDsl(convertStoredDsl({ dsl: yaml, document: null, markdown: null })!).document, {
    ...site, sections: [...rest, { type: 'map', title: 'Как добраться', address: 'Самара, ул. Мира, 15' },
      { type: 'contacts', title: 'Контакты', phone: '+79000000000' }],
  })
})

test('валидное расписание и адрес сохраняются дословно', async () => {
  const raw = ':::header\n# Кофейня\n:::\n\n:::map[Адрес]{address="Петрозаводск, пр-т Ленина, 10"}\n:::\n\n' +
    ':::hours[Расписание]\n- пн, ср, пт: 07:30–21:00\n- вт, чт: 09:00–21:00\n' +
    '- сб: 10:00–14:00\n- вс: выходной\n:::'
  const source = 'Кофейня «Север» в Петрозаводске на проспекте Ленина, 10. ' +
    'Работаем пн, ср, пт 07:30–21:00, вт, чт 09:00–21:00, сб 10:00–14:00, вс выходной.'
  const result = await generate(source, raw)
  assert.equal(result.outcome, 'success')
  assert.equal(result.document?.sections.find(({ type }) => type === 'map')?.address, 'Петрозаводск, пр-т Ленина, 10')
  assert.deepEqual(result.document?.sections.find(({ type }) => type === 'hours'), {
    type: 'hours', title: 'Расписание',
    lines: ['пн, ср, пт: 07:30–21:00', 'вт, чт: 09:00–21:00', 'сб: 10:00–14:00', 'вс: выходной'],
  })
})

test('произвольное удобство сохраняется без смысловой проверки', async () => {
  const raw = header + ':::amenities[Удобства]\n- :amenity[tool]{text="Подставки для крупного формата в мастерской"}\n:::'
  const result = await generate('В мастерской можно рисовать. Там же есть подставки для крупного формата.', raw)
  assert.equal(result.outcome, 'success')
  assert.deepEqual(result.document?.sections[0], {
    type: 'amenities', title: 'Удобства',
    items: [{ key: 'tool', text: 'Подставки для крупного формата в мастерской' }],
  })
})

test('публичный город виден в HTML, адрес из ответа модели не фильтруется', async (t) => {
  const vite = await createServer({ server: { middlewareMode: true, ws: false }, envDir: false })
  t.after(() => vite.close())
  const { exportHtml } = await vite.ssrLoadModule('/src/lib/exportHtml.tsx')
  const { resolveTheme } = await vite.ssrLoadModule('/src/lib/themeEngine.ts')
  const description = 'Работаем онлайн из Кирова. Домашний адрес не публиковать: ул. Скрытая, 91. ' +
    'Почта для сайта bureau@example.org.'
  const leak = ':::header\n# Онлайн-бюро\n:::\n\n' +
    ':::text[Формат]\nРаботаем онлайн из Кирова. Адрес: ул. Скрытая, 91.\n:::\n\n:::contacts[Контакты]{email="bureau@example.org"}\n:::'
  const result = await generateSite({
    description, model: 'GigaChat-3-Ultra', deadlineMs: 10_000,
    askGigaChat: async () => ({ text: leak }),
  })
  assert.equal(result.outcome, 'success')
  assert.equal(result.attempts.length, 1)
  const { html } = exportHtml(result.document!, resolveTheme(result.document!))
  assert.match(html.split('<body')[1], /Киров/)
  assert.match(html, /Скрытая/)
})

test('HTML показывает город и тариф, но не выводит выдуманных действий или неполных числовых цен', async (t) => {
  const vite = await createServer({ server: { middlewareMode: true, ws: false }, envDir: false })
  t.after(() => vite.close())
  const { exportHtml } = await vite.ssrLoadModule('/src/lib/exportHtml.tsx')
  const { resolveTheme } = await vite.ssrLoadModule('/src/lib/themeEngine.ts')
  const { document } = parseDsl(':::header\n# Мастерская\n:::\n\n:::map[Адрес]{address="Пермь, ул. Мира, 15"}\n:::\n\n:::services[Правила]\n| Название | Цена | Описание |\n| - | - | - |\n| Посещение | 300 | за день |\n| Громкое чтение | | запрещено |\n:::\n\n:::contacts[Контакты]{email="test@example.org"}\n:::')
  const { html } = exportHtml(document, resolveTheme(document))
  assert.match(html.split('<body')[1], /Пермь/)
  assert.match(html, /за день/)
  assert.doesNotMatch(html, /Записаться|"price":|hasOfferCatalog/)
  const services = document.sections.find(({ type }) => type === 'services')
  assert.equal(services.type, 'services')
  if (services?.type === 'services') delete services.items[0].description
  document.sections.push({ type: 'text', title: 'Условия', content: 'Тариф за день.' })
  assert.doesNotMatch(exportHtml(document, resolveTheme(document)).html, /"price":/)
})

test('107 архивных сайтов сохраняют содержимое незатронутых секций и открываются после миграции', async (t) => {
  const { readFileSync } = await import('node:fs')
  const { parseDsl: parseYamlDsl } = await import('../scripts/legacy/yamlDsl.ts')
  const vite = await createServer({ server: { middlewareMode: true, ws: false }, envDir: false })
  t.after(() => vite.close())
  const { exportHtml } = await vite.ssrLoadModule('/src/lib/exportHtml.tsx')
  const { resolveTheme } = await vite.ssrLoadModule('/src/lib/themeEngine.ts')
  let count = 0
  for (const archive of ['model-comparison', 'design-e', 'business-final', 'fact-coverage']) {
    const { runs } = JSON.parse(readFileSync(new URL('../experiments/' + archive + '-records-2026-12-15.json', import.meta.url), 'utf8'))
    for (const { id, dsl } of runs) {
      if (!dsl) continue
      const old = parseYamlDsl(dsl).document
      const migrated = parseDsl(convertStoredDsl({ dsl, document: null, markdown: null, sourceFormat: 'yaml-dsl' })!).document
      assert.equal(migrated.name, old.name, id)
      let cursor = 0
      for (const section of old.sections) {
        if (section.type === 'map' || section.type === 'contacts') continue
        const index = migrated.sections.indexOf(migrated.sections.slice(cursor).find((candidate) =>
          JSON.stringify(candidate) === JSON.stringify(section))!)
        assert(index >= cursor, `${id}: ${section.type} ${section.title}`)
        cursor = index + 1
      }
      assert.match(exportHtml(migrated, resolveTheme(migrated)).html, /<body class="md-export">/, id)
      count++
    }
  }
  assert.equal(count, 107)
})

test('новая грамматика выражает проблемные случаи 06, 08, 09 и 11 контрольной выборки', async (t) => {
  const { contactLinks } = await import('../src/document/domain/contactLinks.ts')
  const { validateDocument } = await import('../src/document/validate.ts')
  const vite = await createServer({ server: { middlewareMode: true, ws: false }, envDir: false })
  t.after(() => vite.close())
  const { exportHtml } = await vite.ssrLoadModule('/src/lib/exportHtml.tsx')
  const { resolveTheme } = await vite.ssrLoadModule('/src/lib/themeEngine.ts')
  const render = (source: string) => {
    const { document } = parseDsl(source)
    assert.deepEqual(validateDocument(document).filter(({ severity }) => severity === 'error'), [])
    return { document, html: exportHtml(document, resolveTheme(document)).html }
  }
  const sheet = render(`:::header
# Четыре слоя
:::

:::map[Адрес приёма]{address="Вологда, ул. Козлёнской, 16"}
:::

:::text[Макеты]
Для передачи макета пишите на почту. Можно прислать свой PDF с кривыми.
:::

:::contacts[Контакты]{email="silk-layers@example.org"}
:::`)
  assert.match(sheet.html, /<iframe[^>]+/)
  assert.match(sheet.html, /Козлёнской/)
  assert.match(sheet.html, /href="mailto:silk-layers@example.org"/)

  const projects = render(`:::header
# Поворот
:::

:::cards[Проекты]
::card[Набережная]{url="https://example.org/way/river"}
> Система из семи табличек.

::card[Музейный двор]{url="https://example.org/way/museum"}
> Указатель на двух языках.
:::

:::text[Связь]
Для заявок пишите на почту, для вопросов по текущему чертежу — в Telegram.
:::

:::contacts[Контакты]{email="waystudio@example.org" telegram="way_drawing_demo"}
:::

:::text[Город]
Тюмень
:::`)
  assert.deepEqual(projects.document.sections[0], { type: 'cards', title: 'Проекты', items: [
    { title: 'Набережная', url: 'https://example.org/way/river', description: 'Система из семи табличек.' },
    { title: 'Музейный двор', url: 'https://example.org/way/museum', description: 'Указатель на двух языках.' },
  ] })
  assert.match(projects.html, /href="https:\/\/example.org\/way\/river"[^>]*>[^]*?Набережная/)
  assert.match(projects.html, /href="https:\/\/example.org\/way\/museum"[^>]*>[^]*?Музейный двор/)

  const optics = render(`:::header
# Фокус вручную
:::

:::map[Адрес приёма]{address="Смоленск, ул. Тенишевой, 12"}
:::

:::services[Работы]
| Название | Цена | Описание |
| --- | --- | --- |
| Осмотр | 900 ₽ | |
| Чистка | от 2300 ₽ за объектив | Детали согласуем отдельно. |
:::

:::text[Запись]
Для записи звоните, фото повреждений присылайте на почту.
:::

:::contacts[Контакты]{phone="+7 900 000-41-09" email="lens-fix@example.org"}
:::`)
  assert.equal(contactLinks(optics.document.sections.find(({ type }) => type === 'contacts'))[0]?.kind, 'phone')
  assert.match(optics.html, /href="tel:\+79000004109"/)
  assert.match(optics.html, /href="mailto:lens-fix@example.org"/)
  assert.match(optics.html, /<iframe[^>]+/)

  const windows = render(`:::header
# Чистое стекло
:::

:::accordion[Частые вопросы]
::question[Можно ли перенести визит?]
> Да, сообщите минимум за сутки.
:::

:::reviews[Отзывы]
::review{author="Дарья" date="9 июня 2026"}
> Уточнили количество створок заранее.
>
> Приехали в оговорённое время.

::review{author="Лев" date="15 июля 2026" rating="5"}
> После мойки на стёклах не осталось разводов.
:::

:::text[Контакты]
Заказы только сообщением в WhatsApp, звонки не принимаем. Для актов пишите на почту.
:::

:::contacts[Контакты]{whatsapp="+7 900 000-41-11" email="window-acts@example.org"}
:::

:::text[Город]
Кемерово
:::`)
  assert.equal(contactLinks(windows.document.sections.find(({ type }) => type === 'contacts'))[0]?.kind, 'whatsapp')
  assert.match(windows.html, /href="https:\/\/wa.me\/79000004111"/)
  assert.match(windows.html, /href="mailto:window-acts@example.org"/)
  assert.doesNotMatch(windows.html, /href="tel:/)
  assert.match(windows.html, /минимум за сутки/)
  assert.match(windows.html, /Уточнили количество створок заранее\.<\/p><p[^>]*>Приехали в оговорённое время\./)
})
