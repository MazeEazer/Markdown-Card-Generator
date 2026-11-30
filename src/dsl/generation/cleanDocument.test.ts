import { expect, it } from 'vitest'
import type { DocumentJson } from '../schema/document.ts'
import { cleanDocument } from './cleanDocument.ts'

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
  cleanDocument(document, 'Фотограф Олег, Тула, ул. Садовая, 5', undefined, fixed)
  expect(document.city).toBe('Тула')
  expect(document.title).toBeUndefined()
  expect(document.sections.map(({ type }) => type)).toEqual(['text', 'map', 'contacts'])
  expect(fixed).toEqual(['city-filled', 'title-is-city', 'empty-block', 'hours-empty', 'map-added'])
})

it('карта и блок контактов без данных удаляются, неоднозначный город не добавляется', () => {
  const document: DocumentJson = {
    name: 'A', sections: [{ type: 'map', title: 'Адрес' }, { type: 'contacts', title: 'Контакты' }],
  }
  const fixed: string[] = []
  cleanDocument(document, 'Из Москвы в Тулу', undefined, fixed)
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
  cleanDocument(document, 'Работаем ежедневно с 9:00 до 20:00, кроме последнего понедельника месяца — санитарный день.', undefined, fixed)
  expect(document.sections).toEqual([
    { type: 'hours', title: 'Часы', lines: ['ежедневно: 9:00–20:00'] },
    { type: 'text', title: 'Уточнение к расписанию', content: 'последний понедельник месяца — выходной (санитарный день)' },
  ])
  expect(fixed).toContain('hours-note')
})
