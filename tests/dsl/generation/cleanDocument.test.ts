import { expect, it } from 'vitest'
import type { DocumentJson } from '../../../src/dsl/schema/document.ts'
import { cleanDocument } from '../../../src/dsl/generation/cleanDocument.ts'

it('очищает пустые секции, заполняет город и сохраняет карту с подтверждённым адресом', () => {
  const document: DocumentJson = {
    name: 'Олег', title: 'Тула', address: 'ул. Садовая, 5',
    sections: [
      { type: 'text', title: 'О себе', content: 'Фотограф.' },
      { type: 'services', title: 'Услуги', items: [] },
      { type: 'hours', title: 'Часы', lines: [] },
      { type: 'contacts', title: 'Контакты' },
    ],
  }
  const fixed: string[] = []
  cleanDocument(document, 'Фотограф Олег, Тула, ул. Садовая, 5', fixed)
  expect(document.city).toBe('Тула')
  expect(document.sections.map(({ type }) => type)).toEqual(['text', 'map', 'contacts'])
  expect(fixed).toEqual(['city-filled', 'empty-block', 'hours-empty', 'map-added'])
})

it('карта и блок контактов без данных удаляются, неоднозначный город не добавляется', () => {
  const document: DocumentJson = {
    name: 'A', sections: [{ type: 'map', title: 'Адрес' }, { type: 'contacts', title: 'Контакты' }],
  }
  const fixed: string[] = []
  cleanDocument(document, 'Из Москвы в Тулу', fixed)
  expect(document.sections).toEqual([])
  expect(document.city).toBeUndefined()
  expect(fixed).toEqual(['map-no-address', 'contacts-block-empty'])
})

it('сохраняет открытые часы и явное исключение без выдуманного недельного расписания', () => {
  const document: DocumentJson = {
    name: 'A', sections: [{
      type: 'hours', title: 'Часы',
      lines: ['ежедневно: 09:00–20:00', 'последний понедельник месяца — выходной (санитарный день)'],
    }],
  }
  const fixed: string[] = []
  cleanDocument(document, 'Работаем ежедневно с 9:00 до 20:00, кроме последнего понедельника месяца — санитарный день.', fixed)
  expect(document.sections).toEqual([
    { type: 'hours', title: 'Часы', lines: ['ежедневно: 9:00–20:00'] },
    { type: 'text', title: 'Уточнение к расписанию', content: 'последний понедельник месяца — выходной (санитарный день)' },
  ])
  expect(fixed).toContain('hours-note')
})

it.each([
  ['Принимаю в Казани, район Центр', 'район Центр', true],
  ['Только онлайн. Для корреспонденции ул. Садовая, 8, Тула. Адрес не публикуй.', 'ул. Садовая, 8', false],
])('для описания «%s» карта не добавляется', (description, address, showAddress) => {
  const document: DocumentJson = { name: 'Мастер', address, sections: [{ type: 'map', title: 'Карта' }] }
  cleanDocument(document, description, [])
  expect(document.sections).toEqual([])
  expect(Boolean(document.address)).toBe(showAddress)
})

it.each([
  'Только онлайн. Для корреспонденции ул. Садовая, 8, Тула. Адрес не публикуй. Консультация 1300 ₽.',
  'Не публикуйте адрес: Садовая,8. Город Тула. Консультация 1300 ₽.',
  'Только онлайн. Город Тула. Адрес для писем — ул. Садовая, 8, на сайте его не указывайте. Консультация 1300 ₽.',
])('убирает непубличный адрес из разметки, даже если его нет в шапке: %s', (description) => {
  const document: DocumentJson = {
    name: 'Репетитор', city: 'Тула',
    sections: [
      { type: 'text', title: 'О себе', content: 'Занятия онлайн.\nПринимаю на ул. Садовой, дом 8.' },
      { type: 'accordion', title: 'FAQ', items: [
        { title: 'Где вы?', content: 'Са**до**вая, 8, Тула.' },
        { title: 'Что предлагаете?', content: 'Консультация.' },
      ] },
      { type: 'cards', title: 'Место', items: [{ title: 'Садовая, 8', description: 'Тула' }] },
      { type: 'map', title: 'Карта' },
      { type: 'services', title: 'Цены', items: [{ title: 'Консультация', price: '1300' }] },
    ],
  }
  const fixed: string[] = []
  cleanDocument(document, description, fixed)
  expect(JSON.stringify(document)).not.toMatch(/садов|Са\*\*до|карта/i)
  expect(fixed).toContain('private-address-hidden')
  expect(document.sections).toMatchObject([
    { type: 'text', content: 'Занятия онлайн.' },
    { type: 'accordion', items: [{ title: 'Что предлагаете?', content: 'Консультация.' }] },
    { type: 'services', items: [{ title: 'Консультация', price: '1300' }] },
  ])
  expect(document.city).toBe('Тула')
})

it.each([
  'Адрес не для публикации: ул. Садовая, 8.',
  'Адрес для писем — Садовая, 8. На сайте его не указывайте.',
])('скрывает непубличный адрес в URL и табличной ячейке: %s', (description) => {
  const query = encodeURIComponent('Садовая, 8')
  const document: DocumentJson = {
    name: 'Мастер',
    links: [{ label: 'Карта', url: `https://example.ru/?q=${query}` }],
    sections: [
      { type: 'table', title: 'Информация', headers: ['Поле', 'Значение'], rows: [['Адрес', 'Садовая, 8']] },
      { type: 'text', title: 'Ссылки', content: `[Где мы](https://example.ru/?q=${query})` },
    ],
  }
  cleanDocument(document, description, [])
  expect(document.links).toEqual([])
  expect(document.sections).toEqual([
    { type: 'table', title: 'Информация', headers: ['Поле', 'Значение'], rows: [['Адрес', '']] },
  ])
})

it('сохраняет почтовый адрес, явно разрешённый к публикации', () => {
  const document: DocumentJson = {
    name: 'Мастерская', address: 'ул. Садовая, 8',
    sections: [{ type: 'text', title: 'Почта', content: 'Адрес для писем — ул. Садовая, 8.' }],
  }
  const fixed: string[] = []
  cleanDocument(document, 'Адрес для писем — ул. Садовая, 8, укажите его на сайте. Цены на сайте не указывайте.', fixed)
  expect(document.address).toBe('ул. Садовая, 8')
  expect(document.sections[0]).toMatchObject({ content: 'Адрес для писем — ул. Садовая, 8.' })
  expect(fixed).not.toContain('private-address-hidden')
})
