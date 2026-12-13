import assert from 'node:assert/strict'
import { test } from 'node:test'
import { parseDsl } from '../src/document/dsl.ts'
import { cleanDocument } from '../src/document/generation/cleanDocument.ts'
import { decodeModelDsl } from '../src/document/generation/decode.ts'
import { generateSite } from '../src/document/generation/generate.ts'
import { groundNumbers, groundReviews } from '../src/document/generation/groundFacts.ts'
import type { DocumentJson } from '../src/document/schema/document.ts'

test('цвет CSS и подпись YAML-блока исправляются вместе, правила приватности остаются в силе', async () => {
  const dsl = `:::header
name: Курсы
accent: " Teal "
city: Казань
address: ул. Садовая, 12
:::

:::amenities[Удобства]
- key: card
:::`
  const description = 'Курсы онлайн. Оплата картой. Домашний адрес: Казань, ул. Садовая, 12. Адрес не публиковать.'
  assert.throws(() => parseDsl(dsl))
  assert.throws(() => parseDsl(dsl.split('\n\n')[0]), /accent/)
  assert.equal(decodeModelDsl(dsl.replace(' Teal ', 'unknown-color'), description, 'stop').ok, false)
  let requests = 0
  const result = await generateSite({
    description, model: 'GigaChat-3-Ultra', deadlineMs: 10_000,
    askGigaChat: async () => {
      requests++
      return { text: dsl, finishReason: 'stop' }
    },
  })
  assert.equal(requests, 1)
  assert.equal(result.outcome, 'valid')
  assert.equal(result.document?.accent, '#008080')
  assert.deepEqual(result.document?.sections.map(({ type }) => type), ['amenities'])
  assert.doesNotMatch(JSON.stringify(result.document), /Казан|Садов/)
  assert(result.attempts[0].document?.fixedCodes.includes('dsl-accent-color'))
})

test('ошибка поля оставляет обе исправленные YAML-секции доступными для восстановления', async () => {
  const dsl = `:::header
name: Курсы
accent: unknown-color
:::

:::amenities[Удобства]
- key: card
:::

:::reviews[Отзывы]
- text: Понятно и спокойно
:::`
  const result = await generateSite({
    description: 'Курсы онлайн. Оплата картой. Отзыв: «Понятно и спокойно».',
    model: 'GigaChat-3-Ultra', deadlineMs: 10_000,
    askGigaChat: async () => ({ text: dsl, finishReason: 'stop' }),
  })
  assert.equal(result.outcome, 'recovered')
  assert.equal(result.attempts.length, 2)
  assert.equal(result.document?.accent, undefined)
  assert.deepEqual(result.document?.sections.map(({ type }) => type), ['amenities', 'reviews'])
})

test('отдельное предложение с оценкой относится только к непосредственно предшествующей цитате', () => {
  for (const [source, expected] of [
    ['Отзыв Анны: «Уютно». Оценка 4 из 5. Отзыв Марии: «Удобно».', ['4', undefined]],
    ['Отзыв Анны: «Уютно». Отзыв Марии: «Удобно». Оценка 4 из 5.', [undefined, '4']],
    ['Отзыв Анны: «Уютно». Оценка 4.5 из 5. Отзыв Марии: «Удобно».', [undefined, undefined]],
    ['Отзыв Анны: «Уютно». Оценка 4 из 10. Отзыв Марии: «Удобно».', [undefined, undefined]],
    ['Отзыв Анны: «Уютно». Отзыв Марии: «Удобно». Оценка 4 из 5 за удобство записи.', [undefined, undefined]],
  ] as const) {
    const doc: DocumentJson = { name: 'Курсы', sections: [{
      type: 'reviews', title: 'Отзывы', items: [{ text: 'Уютно', rating: '4' }, { text: 'Удобно', rating: '4' }],
    }] }
    groundReviews(doc, source, [])
    const section = doc.sections[0]
    assert(section.type === 'reviews')
    assert.deepEqual(section.items.map(({ rating }) => rating), expected, source)
  }
})

test('город из частного адреса удаляется из публичных полей и не заполняется снова', () => {
  for (const [description, city, match] of [
    ['Студия работает только онлайн. Домашний адрес для переписки — г. Казань, ул. Садовая, 12.', 'Казань', /Казан|kazan|Садов/iu],
    ['Студия работает только онлайн. Казань, ул. Садовая, 12. Адрес не публиковать.', 'Казань', /Казан|kazan|Садов/iu],
    ['Студия работает только онлайн. Личный адрес: Тайшет, ул. Садовая, 12.', 'Тайшет', /Тайшет|Садов/iu],
  ] as const) {
    for (const fromModel of [true, false]) {
      const doc: DocumentJson = {
        name: 'Студия',
        ...(fromModel ? { city, title: city, address: 'ул. Садовая, 12' } : {}),
        links: [{ label: 'Адрес', url: `https://example.org/${encodeURIComponent(city)}` }],
        sections: [{ type: 'text', title: 'О нас', content: `Город — ${city}.\nСтудия работает только онлайн.` },
          { type: 'map', title: 'Адрес' }],
      }
      const fixed: string[] = []
      cleanDocument(doc, description, fixed)
      assert.doesNotMatch(JSON.stringify(doc), match, description)
      assert.equal(doc.city, undefined)
      assert.deepEqual(doc.sections, [{ type: 'text', title: 'О нас', content: 'Студия работает только онлайн.' }])
      assert(fixed.includes('private-address-hidden'))
      assert(!fixed.includes('city-filled'))
    }
  }
})

test('независимо указанный публичный город сохраняется и может заполнить шапку', () => {
  for (const original of [undefined, 'Казань', 'Самара']) {
    const doc: DocumentJson = { name: 'Студия', city: original, sections: [] }
    cleanDocument(doc, 'Студия работает в Самаре. Домашний адрес для переписки — Казань, ул. Садовая, 12.', [])
    assert.equal(doc.city, 'Самара')
    assert.doesNotMatch(JSON.stringify(doc), /Казан|Садов/iu)
  }
  const doc: DocumentJson = { name: 'Студия', sections: [
    { type: 'text', title: 'О нас', content: 'Город для сайта: Казань.\nДомашний адрес: Казань.' },
  ] }
  cleanDocument(doc, 'Город для сайта: Казань. Домашний адрес — Казань, ул. Садовая, 12.', [])
  assert.equal(doc.city, 'Казань')
  assert.doesNotMatch(JSON.stringify(doc), /Домашний адрес/)
})

test('публичный адрес сам по себе не считается личным', () => {
  const doc: DocumentJson = {
    name: 'Студия', address: 'ул. Садовая, 12', sections: [{ type: 'map', title: 'Карта' }],
  }
  const fixed: string[] = []
  cleanDocument(doc, 'Студия в Казани. Публичный адрес: ул. Садовая, 12.', fixed)
  assert.equal(doc.city, 'Казань')
  assert.equal(doc.address, 'ул. Садовая, 12')
  assert(doc.sections.some(({ type }) => type === 'map'))
  assert(!fixed.includes('private-address-hidden'))
})

test('публичная почта с названием города не делает частный город публичным', () => {
  const doc: DocumentJson = { name: 'Студия', city: 'Казань', sections: [] }
  cleanDocument(doc, 'Публичная почта kazan@example.org. Домашний адрес: Казань, ул. Садовая, 12.', [])
  assert.equal(doc.city, undefined)
})

test('короткая падежная форма города требует контекста и проходит фильтр приватности', () => {
  for (const [description, expected] of [
    ['Работаем в Уфе.', 'Уфа'],
    ['Работаем по Уфе.', 'Уфа'],
    ['Проект называется «Уфе». Студия работает онлайн.', undefined],
    ['Домашний адрес в Уфе, ул. Садовая, 12. Адрес не публиковать.', undefined],
  ] as const) {
    for (const city of [undefined, 'Уфа']) {
      const doc: DocumentJson = { name: 'Студия', city, sections: [] }
      cleanDocument(doc, description, [])
      assert.equal(doc.city, expected, description)
    }
  }
})

test('единица расчёта переносится только при явной привязке к услуге и сумме', () => {
  for (const [description, duration, moved] of [
    ['Настройка — 1 200 ₽ за устройство, выезд отдельно.', 'За устройство', true],
    ['Настройка стоит от 1200 руб. за устройство.', 'За устройство', true],
    ['Настройка стоит от 1200 руб. за устройство целиком.', 'За устройство', false],
    ['Настройка стоит от 11200 ₽ за устройство. Есть тариф от 1200 ₽.', 'За устройство', false],
    ['Доставка стоит от 1200 ₽ за устройство, настройка отдельно.', 'За устройство', false],
    ['Полная настройка стоит от 1200 ₽ за устройство.', 'За устройство', false],
    ['Настройка не стоит от 1200 ₽ за устройство.', 'За устройство', false],
    ['Настройка стоит от 1200 ₽. Выполняем за 30 минут.', 'За 30 минут', false],
  ] as const) {
    const item = { title: 'Настройка', price: description.includes('1 200') ? '1200' : 'от 1200',
      duration, description: 'Гарантия по договору.' }
    const doc: DocumentJson = { name: 'Сервис', sections: [{ type: 'services', title: 'Услуги', items: [item] }] }
    const fixed: string[] = []
    groundNumbers(doc, description, fixed)
    assert.equal(item.duration, moved ? undefined : duration, description)
    assert.equal(item.description, 'Гарантия по договору.')
    assert.equal(item.price.endsWith(' ₽ за устройство'), moved)
    assert.equal(fixed.includes('service-price-unit'), moved)
  }
})

test('дата отзыва допускает падеж месяца, но сохраняет число, год и связь с цитатой', () => {
  const description = 'Отзыв Анны от 11 апреля 2026 года: «Сделали аккуратно». Отзыв Марии от 1 мая 2025 года: «Быстро ответили».'
  const dates = ['11 апрель 2026', 'апреле 2026', '1 апрель 2026', '11 май 2026', '11 апрель 2025', '1 май 2025']
  const doc: DocumentJson = { name: 'Студия', sections: [{
    type: 'reviews', title: 'Отзывы',
    items: dates.map((date) => ({ text: 'Сделали аккуратно', date })),
  }] }
  groundReviews(doc, description, [])
  const section = doc.sections[0]
  assert(section.type === 'reviews')
  assert.deepEqual(section.items.map(({ date }) => date), [dates[0], dates[1], undefined, undefined, undefined, undefined])
})

test('проверка даты не заимствует сведения из соседнего отзыва или части числа', () => {
  const doc: DocumentJson = { name: 'Студия', sections: [{
    type: 'reviews', title: 'Отзывы', items: [{ text: 'Спасибо', date: 'апрель 2026' }, { text: 'Удобно', date: 'март 2026' }],
  }] }
  groundReviews(doc, 'Отзыв: «Спасибо» Отзыв от апреля 2026 года: «Удобно», а марта 12026 года.', [])
  const section = doc.sections[0]
  assert(section.type === 'reviews')
  assert.deepEqual(section.items.map(({ date }) => date), [undefined, undefined])
})

test('прямое указание опубликовать город в независимой фразе не раскрывает частный адрес', () => {
  const hidden = ' Домашний адрес для переписки в Пензе, ул. Садовая, 12. Адрес и Пензу не публиковать.'
  for (const [description, city] of [
    ['Школа работает из Перми, город укажите на сайте.', 'Пермь'],
    ['Школа работает из Перми, город не указывайте на сайте.', undefined],
    ['Школа работает из Перми и Самары, город укажите на сайте.', undefined],
  ] as const) {
    for (const stated of [undefined, 'Пермь']) {
      const doc: DocumentJson = { name: 'Школа', city: stated, address: 'ул. Садовая, 12',
        sections: [{ type: 'map', title: 'Карта' }] }
      cleanDocument(doc, description + hidden, [])
      assert.equal(doc.city, city)
      assert.doesNotMatch(JSON.stringify(doc), /Пенз|Садов|Карта/)
    }
  }
})

test('валидный DSL с ошибкой ширины чинится точечным ремонтом', async () => {
  const source = ':::header\nname: "Каталог"\n:::'
  const broken = source + '\n\n:::table\ntitle: "Цены"\nheaders: ["Товар"]\nrows: [["Товар", "Лишняя ячейка"]]\n:::'
  assert.equal(parseDsl(broken).document.sections.length, 1)
  let calls = 0
  const result = await generateSite({
    description: 'Каталог сувениров, показаны модели без цен.',
    model: 'GigaChat-3-Ultra', deadlineMs: 10000,
    askGigaChat: async (_, __, request) => {
      if (++calls === 2) {
        assert.match(request, /Раздел №1:.*количество ячеек/)
        assert.doesNotMatch(request, /Добавьте телефон/)
      }
      return { text: calls === 1 ? broken : source + '\n\n:::table[Товары]\n| Товар |\n| --- |\n| Модель |\n:::' }
    },
  })
  assert.equal(result.outcome, 'valid')
  assert.equal(calls, 2)
  assert(result.attempts[1].document?.diagnostics.some(({ code }) => code === 'no-contacts'))
})
