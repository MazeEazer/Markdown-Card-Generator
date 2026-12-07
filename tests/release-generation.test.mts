import assert from 'node:assert/strict'
import { test } from 'node:test'
import { cleanDocument } from '../src/document/generation/cleanDocument.ts'
import { groundReviews } from '../src/document/generation/groundFacts.ts'
import type { DocumentJson } from '../src/document/schema/document.ts'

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
