import { expect, it } from 'vitest'
import { toCardData } from '../../src/dsl/cardData.ts'
import { parseDocument } from '../../src/dsl/parser.ts'
import { documentSchema } from '../../src/dsl/schema/document.ts'
import { serialize } from '../../src/dsl/serialize.ts'
import { validate } from '../../src/dsl/validate.ts'

const document = documentSchema.parse({
  name: '42', title: 'Стрижки: мужские и детские', theme: 'noir', accent: '#c39',
  phone: '+79991234567', contacts: { telegram: 'barber_ivan', primary: 'telegram' },
  sections: [
    { type: 'text', title: '', content: 'Описание' },
    { type: 'table', title: 'Таблица', headers: ['Услуга', 'Цена'], rows: [['Стрижка', '1500'], ['Борода']] },
    { type: 'cards', title: 'Работы', items: [{ title: 'Фейд', description: 'Плавный переход\nот кожи', icon: 'star', tags: 'мужская; модная' }] },
    { type: 'accordion', title: 'FAQ', items: [{ title: 'Запись?', content: 'Лучше за день' }] },
    { type: 'code', title: 'Код', lang: 'JS', code: 'let x = 1' },
    { type: 'services', title: 'Услуги', items: [{ title: 'Стрижка', price: '1500', duration: '1 час' }] },
    { type: 'hours', title: 'Часы', lines: ['пн–пт: 10:00–20:00', 'вс: выходной'] },
    { type: 'reviews', title: 'Отзывы', items: [{ text: 'Хорошая стрижка', rating: '5/5' }] },
    { type: 'amenities', title: 'Удобства', items: [{ key: 'parking', text: '10 мест' }] },
    { type: 'map', title: 'Где', address: 'ул. Садовая, 1' },
    { type: 'contacts', title: 'Контакты' },
  ],
})

it('сериализует все 11 типов и сохраняет данные, которые увидит сайт', () => {
  const text = serialize(document)
  expect(text).toContain('title: "Стрижки: мужские и детские"')
  expect(text).toContain('accent: "#cc3399"')
  expect(validate(text).filter((d) => d.severity === 'error')).toEqual([])
  const card = toCardData(parseDocument(text)).data!
  expect(card).toMatchObject({
    name: '42', theme: 'noir', accent: '#cc3399', phone: '+79991234567',
    contacts: document.contacts,
  })
  expect(card.sections.map(({ type }) => type)).toEqual([
    'text', 'table', 'card-grid', 'accordion', 'code-block', 'services', 'hours', 'reviews', 'amenities', 'map', 'contacts',
  ])
  expect(card.sections[1].table?.rows).toEqual([['Стрижка', '1500'], ['Борода', '']])
  expect(card.sections[2].cards?.[0]).toMatchObject({ tags: ['мужская', 'модная'], description: 'Плавный переход от кожи' })
  expect(card.sections[4].code).toEqual({ lang: 'js', code: 'let x = 1' })
  expect(card.sections[5].services?.[0]).toMatchObject({ title: 'Стрижка', price: '1500', duration: '1 час' })
  expect(card.sections[6].hours?.[1]).toEqual({ days: [6], closed: true })
  expect(card.sections[7].reviews?.[0].rating).toBe(5)
  expect(card.sections[8].amenities).toEqual([{ key: 'parking', text: '10 мест' }])
  expect(card.sections[9].map?.address).toBe('ул. Садовая, 1')
})

it('пустая тема и цвет не пишутся, а строковые данные сохраняются', () => {
  expect(serialize({ name: 'auto', theme: 'auto', accent: 'auto', links: [], sections: [] })).toBe('---\nname: auto\n---\n')
})

it('секция без заголовка после первой сохраняет синтаксис разделителя', () => {
  const text = serialize({ name: 'Анна', sections: [
    { type: 'text', title: 'О себе', content: 'Текст' },
    { type: 'text', title: '', content: 'Ещё' },
  ] })
  expect(toCardData(parseDocument(text)).data?.sections[0].content).toBe('Текст\n\n***\nЕщё')
})
