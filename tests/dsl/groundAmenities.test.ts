import { describe, expect, it } from 'vitest'
import { groundAmenities, UNGROUNDED_AMENITY, UNGROUNDED_AMENITY_TEXT } from '../../src/dsl/groundAmenities.ts'
import type { SectionJson } from '../../src/dsl/schema/document.ts'

describe('удобства по описанию', () => {
  it('подтверждает удобство и только названное числовое уточнение', () => {
    const section: Extract<SectionJson, { type: 'amenities' }> = {
      type: 'amenities', title: 'Удобства', items: [
        { key: 'parking', text: '10 мест' }, { key: 'wifi' }, { key: 'card', text: 'Оплата картой' },
      ],
    }
    const fixed: string[] = []
    groundAmenities({ name: 'A', sections: [section] }, 'Парковка и оплата картой', fixed)
    expect(section.items).toEqual([{ key: 'parking' }, { key: 'card', text: 'Оплата картой' }])
    expect(fixed).toEqual([UNGROUNDED_AMENITY_TEXT, UNGROUNDED_AMENITY])
  })

  it('оставляет подтверждённое количество мест', () => {
    const section: Extract<SectionJson, { type: 'amenities' }> = {
      type: 'amenities', title: 'Удобства', items: [{ key: 'parking', text: '10 мест' }],
    }
    const fixed: string[] = []
    groundAmenities({ name: 'A', sections: [section] }, 'Парковка на 10 мест', fixed)
    expect(section.items).toEqual([{ key: 'parking', text: '10 мест' }])
    expect(fixed).toEqual([])
  })
})

it('отрицание парковки и карт не мешает сохранить Wi-Fi', () => {
  const section: Extract<SectionJson, { type: 'amenities' }> = {
    type: 'amenities', title: 'Удобства', items: [
      { key: 'parking' }, { key: 'wifi' }, { key: 'card' }, { key: 'pets' },
    ],
  }
  groundAmenities({ name: 'A', sections: [section] }, 'Парковки нет, Wi-Fi есть. Карты не принимаем. С животными нельзя.', [])
  expect(section.items).toEqual([{ key: 'wifi' }])
})
