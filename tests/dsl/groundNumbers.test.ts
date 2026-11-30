import { describe, expect, it } from 'vitest'
import { processResponse } from '../../src/dsl/generate.ts'
import { groundNumbers, UNGROUNDED_NUMBER } from '../../src/dsl/groundNumbers.ts'
import type { DocumentJson } from '../../src/dsl/schema/document.ts'

const services = (field: string): DocumentJson => {
  const [key, value] = field.split(': ')
  return {
    name: 'A', sections: [{ type: 'services', title: 'Услуги', items: [{ title: 'Услуга', [key]: value }] }],
  }
}
const hours = (lines: string): DocumentJson => ({
  name: 'A', sections: [{ type: 'hours', title: 'Часы', lines: lines.split('\n') }],
})
function apply(document: DocumentJson, description: string): string[] {
  const fixed: string[] = []
  groundNumbers(document, description, fixed)
  return fixed
}
const kept = (document: DocumentJson, description: string) => !apply(document, description).includes(UNGROUNDED_NUMBER)

describe('groundNumbers: цены', () => {
  it('цена из описания — в любой записи', () => {
    expect(kept(services('price: 1500'), 'стрижка 1500р')).toBe(true)
    expect(kept(services('price: 1500'), 'стрижка 1 500 ₽')).toBe(true)
    expect(kept(services('price: от 40000'), 'свадьба — от 40 000 руб.')).toBe(true)
    expect(kept(services('price: от 100 за ноготь'), 'дизайн — от 100 ₽ за ноготь')).toBe(true)
    expect(kept(services('price: 1500–2000'), 'стрижка 1500-2000')).toBe(true)
  })

  it('цена без чисел остаётся; выдуманная — удаляется, услуга остаётся', () => {
    expect(kept(services('price: бесплатно'), 'пробное занятие бесплатно')).toBe(true)
    const document = services('price: 1500')
    const removed = apply(document, 'Маникюр тольятти')
    expect(removed).toEqual([UNGROUNDED_NUMBER])
    expect(document.sections[0]).toMatchObject({ items: [{ title: 'Услуга' }] })
    expect(document.sections[0]).not.toHaveProperty('items.0.price')
  })

  it('цифры телефона — не цены и не часы', () => {
    expect(kept(services('price: 846'), 'звоните 8-846-200-30-40')).toBe(false)
    expect(kept(hours('пн–пт: 10:00–20:00'), 'звоните 8-846-200-30-40, замена масла 800')).toBe(false)
  })
})

describe('groundNumbers: длительность', () => {
  it('«час» = 60 мин, единицы не важны', () => {
    expect(kept(services('duration: 60 мин'), 'Час съёмки — 5000 руб.')).toBe(true)
    expect(kept(services('duration: час'), 'Час съёмки — 5000 руб.')).toBe(true)
    expect(kept(services('duration: 60 мин'), 'Урок 60 минут')).toBe(true)
    expect(kept(services('duration: 45 мин'), '1000 за урок 45 мин')).toBe(true)
    expect(kept(services('duration: 2 часа'), 'съёмка 120 минут')).toBe(true)
    expect(kept(services('duration: 1,5 часа'), 'урок 1,5 часа')).toBe(true)
  })

  it('выдуманная длительность удаляется; без чисел и «часа» — остаётся', () => {
    expect(kept(services('duration: 60 мин'), 'Маникюр тольятти')).toBe(false)
    expect(kept(services('duration: 90 мин'), 'Урок 60 минут')).toBe(false)
    expect(kept(services('duration: весь день'), 'свадьба целый день')).toBe(true)
  })
})

describe('groundNumbers: часы работы', () => {
  it('«с 10ти до 8ми» → 10:00–20:00, «10 20», «с 9 до 21», минуты', () => {
    expect(kept(hours('вт–вс: 10:00–20:00\nпн: выходной'), 'работаю с 10ти до 8ми кроме понедельника')).toBe(true)
    expect(kept(hours('ежедневно: 10:00–20:00'), 'работаем каждый день 10 20')).toBe(true)
    expect(kept(hours('ежедневно: 9:00–21:00'), 'Работаем ежедневно с 9 до 21.')).toBe(true)
    expect(kept(hours('пн–пт: 9:30–18:00'), 'будни 9:30–18')).toBe(true)
    expect(kept(hours('пн–пт: 9:30–18:00'), 'будни с 9 до 18')).toBe(false)
  })

  it('вывод «вс: выходной» из «пн–сб» — допустим (дни не проверяются)', () => {
    expect(kept(hours('пн–сб: 9:00–20:00\nвс: выходной'), 'Работаю пн–сб с 9 до 20')).toBe(true)
  })

  it('не подтвердилась одна строка — часы удаляются целиком, раздел — вместе с ними', () => {
    const removed = apply(hours('пн–пт: 10:00–20:00\nсб: 11:00–18:00'), 'с 10 до 20')
    expect(removed).toEqual([UNGROUNDED_NUMBER])
    const { autofix } = processResponse(JSON.stringify({
      name: 'A',
      sections: [
        { type: 'text', title: 'О нас', content: 'Текст.' },
        { type: 'hours', title: 'Часы работы', lines: ['пн–пт: 10:00–20:00', 'сб: 11:00–18:00'] },
      ],
    }), 'с 10 до 20')
    expect(autofix!.output).toBe('---\nname: A\n---\n\n## О нас\nТекст.\n')
    expect(autofix!.fixedCodes).toEqual([UNGROUNDED_NUMBER, 'hours-empty'])
  })

  it('круглосуточно — только если так сказано', () => {
    expect(kept(hours('ежедневно: круглосуточно'), 'работаем круглосуточно')).toBe(true)
    expect(kept(hours('ежедневно: круглосуточно'), 'работаем ежедневно')).toBe(false)
  })
})
