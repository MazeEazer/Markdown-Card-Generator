// Рендер блоков во всех 4 темах — так же, как при экспорте HTML (renderToStaticMarkup).
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { barbershop } from '../../../src/data/templates/barbershop'
import { THEME_NAMES } from '../../../src/dsl/schema/frontmatter'
import { parseCardMarkdown } from '../../../src/lib/parser'
import { resolveTheme } from '../../../src/lib/themeEngine'
import { THEMES } from '../../../src/themes/index'

function render(markdown: string, theme: (typeof THEME_NAMES)[number]): string {
  const data = parseCardMarkdown(markdown).data!
  const Theme = THEMES[theme]
  return renderToStaticMarkup(<Theme data={data} colors={resolveTheme(data, theme).colors} />)
}

const business = `---
name: Барбершоп «Борода»
phone: 8-999-123-45-67
address: ул. Ленина, 10
city: Самара
contacts:
  telegram: barber_ivan
  whatsapp: +7 999 123-45-67
  max: https://max.ru/u/f9LHodD0cOKGmHmt
  email: hello@barber.ru
---
## Контакты
:::contacts
:::
`

const services = `---
name: Барбершоп «Борода»
contacts:
  telegram: barber_ivan
  primary: telegram
---
## Услуги
:::services
title: Мужская стрижка
price: 1500
duration: 60 мин
description: С мытьём головы

title: Борода
price: от 800
:::
`

const hours = `---
name: Барбершоп «Борода»
phone: +7 999 123-45-67
---
## Часы работы
:::hours
пн–пт: 10:00–20:00
сб: 11:00–18:00
вс: выходной
:::
`

const reviews = `---
name: Барбершоп «Борода»
phone: +7 999 123-45-67
---
## Отзывы
:::reviews
author: Алексей
text: Лучший фейд в городе
rating: 5
date: март 2026

author: Ольга
text: Аккуратно и быстро
rating: 4
:::
`

const amenities = `---
name: Студия «Лапки»
phone: +7 999 123-45-67
---
## Удобства
:::amenities
key: parking
text: бесплатная, 10 мест

key: wifi

key: sauna
:::
`

describe.each(THEME_NAMES)('тема %s', (theme) => {
  it('одна <section> на секцию и один <header> — по ним превью находит строку в редакторе', () => {
    const sections = parseCardMarkdown(barbershop).data!.sections.length
    const html = render(barbershop, theme)
    expect(html.match(/<section[\s>]/g)).toHaveLength(sections)
    expect(html.match(/<header[\s>]/g)).toHaveLength(1)
  })

  it(':::map — адрес, карта Яндекса и кнопки', () => {
    const html = render(business.replace(':::contacts', ':::map'), theme)
    expect(html).toContain('Самара, ул. Ленина, 10')
    expect(html).toMatch(/<iframe src="https:\/\/yandex\.ru\/map-widget\/v1\/\?text=[^"]+&amp;z=16" title="Карта: Самара, ул\. Ленина, 10" loading="lazy"/)
    expect(html).toContain('href="https://yandex.ru/maps/?text=')
    expect(html).toContain('href="https://2gis.ru/search/')
  })

  it(':::reviews — средняя оценка, звёзды, автор и дата', () => {
    const html = render(reviews, theme)
    expect(html).toContain('4,5')
    expect(html).toContain('2 отзыва')
    expect(html).toContain('«Лучший фейд в городе»')
    expect(html).toContain('Алексей')
    expect(html).toContain('март 2026')
    expect(html).toContain('aria-label="Оценка 4 из 5"')
  })

  it(':::amenities — иконка, название по умолчанию и уточнение; неизвестный key — как есть', () => {
    const html = render(amenities, theme)
    expect(html).toContain('Парковка')
    expect(html).toContain('бесплатная, 10 мест')
    expect(html).toContain('Wi-Fi')
    expect(html).toContain('sauna')
    expect(html.match(/class="md-amenities"/g)).toHaveLength(1)
    expect(html.match(/<li[\s>]/g)).toHaveLength(3)
    expect(html.match(/<svg[\s>]/g)!.length).toBeGreaterThanOrEqual(3)
  })

  it(':::reviews — отзыв без автора (анонимный из описания) показывается без пустого имени', () => {
    const html = render(reviews.replace(/author: Алексей\n/, '').replace(/author: Ольга\n/, ''), theme)
    expect(html).toContain('«Лучший фейд в городе»')
    expect(html).toContain('март 2026')
    expect(html).not.toContain('<span style="font-weight:600"></span>')
    expect(html).not.toContain('> · март')
  })

  it(':::hours — таблица часов и бейдж со статусом', () => {
    const html = render(hours, theme)
    expect(html).toContain('Пн–пт')
    expect(html).toContain('10:00–20:00')
    expect(html).toContain('выходной')
    expect(html).toContain('data-md-hours="[{&quot;days&quot;:[0,1,2,3,4]')
    expect(html).toMatch(/data-md-hours-text="">(Открыто до|Закрыто)/)
  })

  it(':::services — цены с ₽ и кнопка «Записаться» на главный контакт', () => {
    const html = render(services, theme)
    expect(html).toContain('Мужская стрижка')
    expect(html).toContain('1\u00a0500\u00a0₽')
    expect(html).toContain('от\u00a0800\u00a0₽')
    expect(html.match(/href="https:\/\/t\.me\/barber_ivan"[^>]*>Записаться/g)).toHaveLength(2)
  })

  it(':::services без контактов — без кнопки', () => {
    expect(render(services.replace(/contacts:\n {2}telegram: barber_ivan\n {2}primary: telegram\n/, ''), theme)).not.toContain('Записаться')
  })

  it(':::contacts — телефон, адрес и ссылки на мессенджеры', () => {
    const html = render(business, theme)
    expect(html).toContain('href="tel:+79991234567"')
    expect(html).toContain('+7 999 123-45-67')
    expect(html).toContain('Самара, ул. Ленина, 10')
    expect(html).toContain('href="https://t.me/barber_ivan"')
    expect(html).toContain('href="https://wa.me/79991234567"')
    expect(html).toContain('href="https://max.ru/u/f9LHodD0cOKGmHmt"')
    expect(html).toContain('href="mailto:hello@barber.ru"')
  })
})
