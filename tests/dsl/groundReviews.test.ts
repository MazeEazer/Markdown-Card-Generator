import { describe, expect, it } from 'vitest'
import { groundReviews, UNGROUNDED_REVIEW } from '../../src/dsl/groundReviews.ts'
import type { SectionJson } from '../../src/dsl/schema/document.ts'

describe('отзывы по описанию', () => {
  it('удаляет выдуманный отзыв и непроверенные автора, рейтинг и дату из настоящего', () => {
    const section: Extract<SectionJson, { type: 'reviews' }> = {
      type: 'reviews', title: 'Отзывы', items: [
        { author: 'Мария', text: 'Сдала ЕГЭ на 92', rating: '5', date: 'март 2026' },
        { text: 'Очень внимательный репетитор' },
      ],
    }
    const fixed: string[] = []
    groundReviews({ name: 'A', sections: [section] }, 'Отзыв «Сдала ЕГЭ на 92». Занятий в неделю: 5', fixed)
    expect(section.items).toEqual([{ text: 'Сдала ЕГЭ на 92' }])
    expect(fixed).toEqual(Array(4).fill(UNGROUNDED_REVIEW))
  })

  it('сохраняет названную оценку и дословный отзыв', () => {
    const section: Extract<SectionJson, { type: 'reviews' }> = {
      type: 'reviews', title: 'Отзывы', items: [{ author: 'Аня', text: 'Сдал ЕГЭ на 92 балла', rating: '5' }],
    }
    const fixed: string[] = []
    groundReviews({ name: 'A', sections: [section] }, 'Отзыв, Аня: «Сдал ЕГЭ на 92 балла», 5 звёзд', fixed)
    expect(section.items).toEqual([{ author: 'Аня', text: 'Сдал ЕГЭ на 92 балла', rating: '5' }])
    expect(fixed).toEqual([])
  })
})

it.each([
  ['Сергей', [{ author: 'Сергей', text: 'Всё быстро' }]],
  ['Андрей', [{ text: 'Всё быстро' }]],
])('сверяет имя «%s» с формой «от Сергея» у цитаты', (author, expected) => {
  const section: Extract<SectionJson, { type: 'reviews' }> = {
    type: 'reviews', title: 'Отзывы', items: [{ author, text: 'Всё быстро' }],
  }
  groundReviews({ name: 'Мастерская', sections: [section] }, 'Отзыв от Сергея: «Всё быстро».', [])
  expect(section.items).toEqual(expected)
})

it('не переносит автора и оценку от соседнего отзыва', () => {
  const section: Extract<SectionJson, { type: 'reviews' }> = {
    type: 'reviews', title: 'Отзывы', items: [{ author: 'Илья', text: 'Мне понравился свет', rating: '4' }],
  }
  groundReviews(
    { name: 'A', sections: [section] },
    'Отзыв Ильи: «Фотографии получили вовремя», 4 из 5. Отзыв Ольги: «Мне понравился свет».',
    [],
  )
  expect(section.items).toEqual([{ text: 'Мне понравился свет' }])
})
