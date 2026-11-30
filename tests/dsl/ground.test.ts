import { describe, expect, it } from 'vitest'
import { parse } from 'yaml'
import { groundContacts, namesForeignCurrency, UNGROUNDED } from '../../src/dsl/ground.ts'
import type { DocumentJson } from '../../src/dsl/schema/document.ts'

function kept(fields: string, description: string): boolean {
  const document: DocumentJson = { ...parse(fields), name: 'Тест', sections: [] }
  const fixed: string[] = []
  groundContacts(document, description, fixed)
  return fixed.length === 0
}

describe('контакты по описанию', () => {
  it('телефон — по цифрам в любой записи', () => {
    expect(kept('phone: +7 999 123-45-67', 'Звоните 8-999-123-45-67')).toBe(true)
    expect(kept('phone: +7 999 123-45-67', 'тел. 8 (999) 123 45 67')).toBe(true)
    expect(kept('phone: +7 999 123-45-67', 'номер +79991234567')).toBe(true)
    expect(kept('phone: +7 999 765-43-21', 'Звоните 8-999-123-45-67')).toBe(false)
  })

  it('phone — только номер для звонков или без указания мессенджера; whatsapp — любой номер из описания', () => {
    expect(kept('phone: +7 903 111-22-33', 'Пишите в WhatsApp +7 903 111-22-33')).toBe(false)
    expect(kept('contacts:\n  whatsapp: +7 903 111-22-33', 'Пишите в WhatsApp +7 903 111-22-33')).toBe(true)
    expect(kept('phone: +7 903 111-22-33', 'Запись в тг @anna_math или по телефону 8 903 111 22 33')).toBe(true)
    expect(kept('phone: +7 903 111-22-33', 'Анна, 8-903-111-22-33')).toBe(true)
  })

  it('whatsapp — номер для мессенджера или без уточнения; номер «по телефону» — не WhatsApp', () => {
    expect(kept('contacts:\n  whatsapp: +7 912 345-67-89', 'Запись в Instagram olga.nails.ekb или по телефону 8 (912) 345-67-89')).toBe(false)
    expect(kept('contacts:\n  whatsapp: +7 917 555-12-34', 'Телефон +7 917 555-12-34, Telegram topor_kzn')).toBe(false)
    expect(kept('contacts:\n  whatsapp: +7 912 777-33-21', 'пишите в тг @ivan_barber или ватсап 8-912-777-33-21')).toBe(true)
    expect(kept('contacts:\n  whatsapp: +7 912 777-33-21', 'Телефон и WhatsApp: 8-912-777-33-21')).toBe(true)
    expect(kept('contacts:\n  whatsapp: +7 912 777-33-21', 'Анна, 8-912-777-33-21')).toBe(true)
  })

  it('ссылка на профиль подтверждается именем пользователя или номером', () => {
    expect(kept('links:\n  - label: Портфолио\n    url: https://instagram.com/maria_foto_ekb', 'Портфолио: инстаграм maria_foto_ekb')).toBe(true)
    expect(kept('links:\n  - label: Telegram\n    url: https://t.me/fizika_ilya', 'Пишите в тг fizika_ilya')).toBe(true)
    expect(kept('links:\n  - label: WhatsApp\n    url: https://wa.me/79221234567', 'вотсап +79221234567')).toBe(true)
    expect(kept('links:\n  - label: Instagram\n    url: https://instagram.com/other_name', 'инстаграм maria_foto_ekb')).toBe(false)
  })

  it('имя пользователя — без @, из ссылки тоже', () => {
    expect(kept('contacts:\n  telegram: barber_ivan', 'пишите в тг @barber_ivan')).toBe(true)
    expect(kept('contacts:\n  telegram: barber_ivan', 'https://t.me/barber_ivan')).toBe(true)
    expect(kept('contacts:\n  vk: anna_math', 'страница vk.com/anna_math')).toBe(true)
    expect(kept('contacts:\n  vk: https://vk.com/anna_math', 'ВКонтакте: anna_math')).toBe(true)
    expect(kept('contacts:\n  instagram: olga.nails', 'инстаграм olga.nails.ekb')).toBe(false)
    expect(kept('contacts:\n  telegram: barber', 'пишите в тг @barber_ivan')).toBe(false)
  })

  it('почта и ссылки — по адресу; ссылка с путём — целиком, без пути — по домену', () => {
    expect(kept('contacts:\n  email: Anna@Example.ru', 'почта anna@example.ru')).toBe(true)
    expect(kept('contacts:\n  website: https://anna-math.ru/', 'мой сайт anna-math.ru')).toBe(true)
    expect(kept('contacts:\n  website: https://anna-math.ru', 'мой сайт www.anna-math.ru')).toBe(true)
    expect(kept('contacts:\n  max: https://max.ru/u/abc123', 'MAX: https://max.ru/u/abc123')).toBe(true)
    expect(kept('contacts:\n  max: https://max.ru/u/zzz', 'MAX: https://max.ru/u/abc123')).toBe(false)
    expect(kept('links:\n  - label: Отзывы\n    url: https://vk.com/topic-1', 'отзывы: vk.com/topic-1')).toBe(true)
    expect(kept('links:\n  - label: Отзывы\n    url: https://vk.com/other', 'отзывы: vk.com/topic-1')).toBe(false)
  })

})

describe('адрес и город по описанию', () => {
  it('адрес — по основам слов и числам: склонение, «ул.» и регистр не важны', () => {
    expect(kept('address: ул. Садовая, 5', 'Барбершоп на ул. Садовой, 5 в Казани')).toBe(true)
    expect(kept('address: ул. Баумана, 15', 'казань баумана 15')).toBe(true)
    expect(kept('address: ул. Мира 25, 2 этаж', 'в Тольятти, ул. Мира 25, 2 этаж')).toBe(true)
    expect(kept('address: район Химмаш', 'район химмаш екб')).toBe(true)
    expect(kept('address: Академгородок', 'у меня дома в Новосибирске (Академгородок)')).toBe(true)
  })

  it('выдуманный адрес или другой номер дома — удаляется', () => {
    expect(kept('address: ул. Ленина, 15', 'Coffee shop in Moscow, latte 250')).toBe(false)
    expect(kept('address: ул. Садовая, 7', 'на ул. Садовой, 5')).toBe(false)
    expect(kept('address: ул. Садовая, 5, центр', 'на ул. Садовой, 5')).toBe(false)
  })

  it('город — по основе, сокращению или английскому названию', () => {
    expect(kept('city: Казань', 'в Казани')).toBe(true)
    expect(kept('city: Екатеринбург', 'район химмаш екб')).toBe(true)
    expect(kept('city: Санкт-Петербург', 'Фотограф, Санкт-Петербург')).toBe(true)
    expect(kept('city: Москва', 'Coffee shop in Moscow')).toBe(true)
    expect(kept('city: Тольятти', 'Маникюр тольятти')).toBe(true)
    expect(kept('city: Москва', 'Студия маникюра в Самаре')).toBe(false)
  })

})

it('удаляет только выдуманный адрес карты, аватар и ссылки, оставляет подтверждённые', () => {
  const document: DocumentJson = {
    name: 'Фото', avatar: 'https://example.com/logo', address: 'ул. Садовая, 5',
    links: [{ label: 'Фото', url: 'https://t.me/dmitry_photo' }, { label: 'Лишняя', url: 'https://example.com' }],
    sections: [
      { type: 'map', title: 'Адрес', address: 'ул. Садовая, 7' },
      { type: 'cards', title: 'Работы', items: [
        { title: 'Портреты', url: 'https://t.me/dmitry_photo' },
        { title: 'Свадьба', url: 'https://example.com/wedding' },
      ] },
    ],
  }
  const fixed: string[] = []
  groundContacts(document, 'На ул. Садовой, 5. Портфолио t.me/dmitry_photo', fixed)
  expect(fixed).toEqual(Array(4).fill(UNGROUNDED))
  expect(document.address).toBe('ул. Садовая, 5')
  expect(document.avatar).toBeUndefined()
  expect(document.links).toEqual([{ label: 'Фото', url: 'https://t.me/dmitry_photo' }])
  expect(document.sections).toEqual([
    { type: 'map', title: 'Адрес' },
    { type: 'cards', title: 'Работы', items: [
      { title: 'Портреты', url: 'https://t.me/dmitry_photo' }, { title: 'Свадьба' },
    ] },
  ])
})

it.each(['Стрижка 1500 тенге', 'Стрижка 1500 ₸', 'Haircut $20', 'Стрижка 20 евро', 'Стоимость в белорусских рублях'])(
  'распознаёт цену в другой валюте (%s)',
  (description) => expect(namesForeignCurrency(description)).toBe(true),
)

it('тг для записи не считается тенге', () => {
  expect(namesForeignCurrency('Барбершоп, стрижка 1500, тг ivan_borodach', 'KZT')).toBe(false)
  expect(namesForeignCurrency('Стрижка 1500', 'RUB')).toBe(false)
})

it('сверяет название улицы из английского описания, сохраняя требование точного номера', () => {
  const source = 'Barbershop in Kazan, Bauman st. 22.'
  expect(kept('address: ул. Баумана, 22', source)).toBe(true)
  expect(kept('address: ул. Баумана, 23', source)).toBe(false)
  expect(kept('address: ул. Бауманская, 22', source)).toBe(false)
})
