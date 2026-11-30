import { describe, expect, it } from 'vitest'
import { groundAmenities, UNGROUNDED_AMENITY, UNGROUNDED_AMENITY_TEXT } from './groundAmenities.ts'
import type { SectionJson } from './schema/document.ts'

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
