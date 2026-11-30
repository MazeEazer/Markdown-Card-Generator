import { describe, expect, it } from 'vitest'
import { barbershop as barbershopTemplate } from '../../data/templates/barbershop.ts'
import { nails as nailsTemplate } from '../../data/templates/nails.ts'
import { photographer as photographerTemplate } from '../../data/templates/photographer.ts'
import { tutor as tutorTemplate } from '../../data/templates/tutor.ts'
import { parseDocument } from '../parser.ts'
import { letters } from '../words.ts'
import type { DocumentJson } from '../schema/document.ts'
import { applyNicheProfile, BUSINESS_FIXED, PROFILE_SECTIONS, PROFILE_STYLE, STYLE_WORDS } from './apply.ts'
import { detectNiche, NICHES, PROFILES, profileOf } from './index.ts'


describe('профиль = шаблон', () => {
  const templates = { barbershop: barbershopTemplate, nails: nailsTemplate, tutor: tutorTemplate, photographer: photographerTemplate }

  it.each(['barbershop', 'nails', 'tutor'] as const)('%s: порядок и названия разделов, тема и accent как в шаблоне', (id) => {
    const profile = PROFILES[id]
    const template = templates[id]
    const expected = parseDocument(template).sections.map((s) => s.title)
    // разделы шаблона — подпоследовательность профиля с теми же названиями и порядком
    const profileTitles = profile.sections.map((s) => s.title)
    let at = 0
    for (const title of expected) {
      at = profileTitles.indexOf(title, at)
      expect(at, `«${title}» есть в профиле по порядку`).toBeGreaterThanOrEqual(0)
    }
    const data = parseDocument(template).frontmatter!.data
    expect(data.theme).toBe(profile.theme)
    expect(data.accent).toBe(profile.accent)
  })

  it('photographer: один раздел «Услуги и цены» вместо «Направления» + «Стоимость»; остальной порядок и тема как в шаблоне', () => {
    const profile = PROFILES.photographer
    const rest = parseDocument(photographerTemplate).sections.map((s) => s.title).filter((t) => t !== 'Направления' && t !== 'Стоимость')
    const profileRest = profile.sections.map((s) => s.title).filter((t) => t !== 'Услуги и цены')
    let at = 0
    for (const title of rest) {
      at = profileRest.indexOf(title, at)
      expect(at, title).toBeGreaterThanOrEqual(0)
    }
    expect(profile.sections.map((s) => s.title)).toContain('Услуги и цены')
    const data = parseDocument(photographerTemplate).frontmatter!.data
    expect(data.theme).toBe(profile.theme)
    expect(data.accent).toBe(profile.accent)
  })

  it('отзывы и вопросы — в профиле для порядка, но не в промпте', () => {
    for (const niche of NICHES) {
      for (const slot of ['reviews', 'accordion'] as const) {
        expect(niche.sections.find((s) => s.slot === slot)?.inPrompt, `${niche.business}/${slot}`).toBe(false)
      }
    }
  })

  it('other: названия не принудительные, оформление не задано', () => {
    expect(PROFILES.other.renameSections).toBe(false)
    expect(PROFILES.other.theme).toBeUndefined()
    expect(profileOf('nope')).toBeNull()
  })
})

describe('detectNiche', () => {
  it.each([
    ['Барбершоп «Топор» на Садовой, мужская стрижка 1200', 'barbershop'],
    ['Парикмахерская, стрижки и борода', 'barbershop'],
    ['Мастер маникюра, гель-лак, педикюр', 'nails'],
    ['Репетитор по математике, готовлю к ЕГЭ', 'tutor'],
    ['Фотограф, свадьбы и фотосессии', 'photographer'],
  ])('«%s» → %s', (description, expected) => expect(detectNiche(description)).toBe(expected))

  it.each([
    'Стрижка собак, груминг',
    'Груминг: стрижка кошек и собак, мытьё',
    'Стригу питомцев на дому',
    'Кондитер, торты на заказ',
    'Салон красоты: маникюр и стрижка',
    'Ремонт обуви',
  ])('«%s» → не угадываем (null)', (description) => expect(detectNiche(description)).toBeNull())
})

describe('профиль документа JSON', () => {
  it('явная ниша, стабильный порядок и оформление', () => {
    const document: DocumentJson = {
      name: 'A', business: 'other', theme: 'minimal',
      sections: [
        { type: 'contacts', title: 'Запись' },
        { type: 'amenities', title: 'Удобства', items: [{ key: 'parking' }] },
        { type: 'services', title: 'Прайс', items: [{ title: 'Маникюр' }] },
        { type: 'reviews', title: 'Клиенты', items: [{ text: 'Текст' }] },
        { type: 'text', title: 'Кто я', content: 'Мастер' },
        { type: 'text', title: 'Адреса', content: 'Два адреса' },
      ],
    }
    const fixed: string[] = []
    applyNicheProfile(document, 'nails', 'Маникюр 900', fixed)
    expect(document).toMatchObject({ business: 'nails', theme: 'glass', accent: '#8e44ad' })
    expect(document.sections.map(({ title }) => title)).toEqual([
      'О студии', 'Услуги и цены', 'Удобства', 'Адреса', 'Отзывы', 'Контакты',
    ])
    expect(fixed).toEqual([BUSINESS_FIXED, PROFILE_SECTIONS, PROFILE_STYLE])
    const again: string[] = []
    applyNicheProfile(document, 'nails', 'Маникюр 900', again)
    expect(again).toEqual([])
  })

  it('отбрасывает неподтверждённую нишу и сохраняет явно заданный стиль', () => {
    const document: DocumentJson = { name: 'A', business: 'barbershop', theme: 'noir', accent: '#123456', sections: [] }
    const fixed: string[] = []
    applyNicheProfile(document, undefined, 'Груминг, тёмная тема сайта', fixed)
    expect(document).toMatchObject({ business: 'other', theme: 'noir', accent: '#123456' })
    expect(fixed).toEqual([BUSINESS_FIXED])
    applyNicheProfile(document, 'nails', 'Маникюр, тёмная тема сайта', fixed)
    expect(document).toMatchObject({ business: 'nails', theme: 'noir', accent: '#123456' })
  })

  it.each(['дизайн ногтей', 'оформление бороды'])('«%s» не задаёт стиль сайта', (text) => {
    expect(STYLE_WORDS.test(letters(text))).toBe(false)
  })
})
