import { expect, it } from 'vitest'
import { EXAMPLE_JSON } from '../fixtures/generation/promptExample.ts'
import { processResponse } from '../../src/dsl/generate.ts'
import { removePlaceholders } from '../../src/dsl/placeholders.ts'
import type { DocumentJson } from '../../src/dsl/schema/document.ts'

it('убирает заглушку, чистит пустое поле и сохраняет подтверждённое название услуги', () => {
  const document: DocumentJson = {
    name: 'Лапки', city: 'город — из описания', sections: [
      { type: 'text', title: 'О нас', content: 'Текст — из описания\nРаботаю ежедневно.' },
      { type: 'services', title: 'Услуги', items: [
        { title: 'Маникюр с покрытием — из описания', duration: '—', price: '1800' },
        { title: 'Название услуги 1 — из описания', price: '900' },
      ] },
      { type: 'accordion', title: 'Вопросы', items: [{ title: 'Вопрос 1 — из описания', content: 'Текст ответа' }] },
    ],
  }
  const fixed: string[] = []
  removePlaceholders(document, 'Маникюр с покрытием 1800. Работаю ежедневно.', fixed)
  expect(document.city).toBeUndefined()
  expect(document.sections).toEqual([
    { type: 'text', title: 'О нас', content: 'Работаю ежедневно.' },
    { type: 'services', title: 'Услуги', items: [{ title: 'Маникюр с покрытием', price: '1800' }] },
    { type: 'accordion', title: 'Вопросы', items: [] },
  ])
  expect(fixed).toContain('placeholder-stripped')
  expect(fixed).toContain('placeholder-value')
  expect(fixed).toContain('empty-field')
})

it('пример из промпта не переносит заглушки в готовый MD Card', () => {
  const result = processResponse(JSON.stringify(EXAMPLE_JSON), 'Барбершоп в Самаре')
  expect(result.autofix?.output).not.toMatch(/из описания|900 000-00-00|vash_telegram|example\.ru/)
  expect(result.autofix?.counts.errors).toBe(0)
})
