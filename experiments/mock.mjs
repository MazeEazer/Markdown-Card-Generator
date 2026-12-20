import { serializeDsl } from '../src/document/dsl.ts'
import { handleGenerate } from '../supabase/functions/generate-site/handler.ts'
import { GIGACHAT_PARAMS } from '../supabase/functions/_shared/gigachat.ts'

const services = (...items) => ({
  type: 'services', title: 'Услуги', items: items.map(([title, price]) => ({ title, price })),
})
const hours = (...lines) => ({ type: 'hours', title: 'Часы работы', lines })
const amenities = (...keys) => ({ type: 'amenities', title: 'Удобства', items: keys.map((key) => ({ key })) })
const text = (content) => ({ type: 'text', title: 'О нас', content })
const map = (address) => ({ type: 'map', title: 'Адрес', address })
const contacts = (channels) => ({ type: 'contacts', title: 'Контакты', ...channels })

// Искусственные ответы для проверки эксперимента. Часть фактов специально пропущена.
const ANSWERS = {
  '1': {
    name: 'Барбершоп «Бруклин»', theme: 'noir', accent: '#ad2929',
    sections: [
      services(['Мужская стрижка', '1500'], ['Оформление бороды', '800'], ['Стрижка и борода', '2100'], ['Детская стрижка', '900']),
      hours('пн–пт: 10:00–21:00', 'сб–вс: 11:00–19:00'), amenities('wifi', 'coffee', 'parking'),
      map('Краснодар, ул. Красная, 15'), contacts({ phone: '+79000000000' }),
    ],
  },
  '2': { name: 'Фотограф', sections: [text('Казань. Портретная и семейная фотосъёмка.')] },
  '3': {
    name: 'Студия маникюра «Луна»', sections: [
      services(['Маникюр без покрытия', '1200'], ['Маникюр с покрытием', 'от 1800'], ['Наращивание ногтей', '2500–4000'],
        ['Консультация', 'бесплатно'], ['Сложный индивидуальный дизайн', 'по договорённости']),
      hours('ежедневно: 09:00–20:00'),
    ],
  },
  '4': {
    name: 'Компьютерный клуб «Пиксель»', sections: [
      services(['Час игры', '200']),
      hours('пн: выходной', 'вт–чт: 12:00–23:00', 'пт: 18:00–04:00', 'сб: круглосуточно', 'вс: 10:00–22:00'),
    ],
  },
  '6': {
    name: 'Кофейня «Зёрна»',
    sections: [services(['Эспрессо', '150'], ['Капучино', '220'], ['Латте', '250'], ['Раф', '290'], ['Круассан', '180']),
      hours('пн–пт: 08:00–21:00', 'сб–вс: 09:00–22:00'), amenities('wifi'), map('Самара, ул. Ленинградская, 35')],
  },
  '7': {
    name: 'Максим — ремонт компьютеров', theme: 'minimal', accent: '#225daa',
    sections: [services(['Диагностика', 'бесплатно'], ['Установка Windows', '1500'], ['Чистка ноутбука', 'от 2000'], ['Замена термопасты', '1000']),
      hours('ежедневно: 10:00–20:00'),
      { type: 'reviews', title: 'Отзывы', items: [{ text: 'Быстро починил ноутбук, всё объяснил', author: 'Алексей', rating: '5' }] }, text('Работаю в Самаре.'), contacts({ phone: '+79001234567', telegram: 'master_max_test' })],
  },
  '8': {
    name: 'Код с нуля', accent: '#8c45be',
    sections: [
      { type: 'table', title: 'Курсы', headers: ['Курс', 'Продолжительность', 'Стоимость'], rows: [
        ['Основы HTML и CSS', '4 недели', '5000 ₽'], ['JavaScript', '6 недель', '8000 ₽'], ['React', '5 недель', '7000 ₽'],
      ] },
      { type: 'accordion', title: 'Частые вопросы', items: [
        { title: 'Нужен ли опыт программирования?', content: 'Нет.' },
        { title: 'Можно ли совмещать обучение с работой?', content: 'Да.' },
        { title: 'Выдаётся ли сертификат?', content: 'Нет.' },
      ] },
      contacts({ email: 'school@example.com' }),
    ],
  },
  '9': {
    name: 'Автомойка «Чисто»',
    sections: [services(['Мойка легковой машины', '600'], ['Мойка внедорожника', '900'], ['Комплексная уборка салона', 'от 1500'],
      ['Химчистка', 'от 5000']), hours('ежедневно: 08:00–22:00'), amenities('waiting', 'wifi', 'coffee'), map('Самара, Московское шоссе, 18'), contacts({ phone: '89001234567' })],
  },
  '10': {
    name: 'Екатерина — дизайнер интерьеров', theme: 'minimal',
    sections: [text('Казань. Интерьеры квартир и загородных домов, работа очно и удалённо.'), contacts({ telegram: 'design_kate_test' })],
  },
  'private-address': {
    name: 'Репетитор Ирина',
    sections: [text('Занятия онлайн.\nДомашний адрес: ул. Тихая, 72.'), map('Казань, ул. Тихая, 72'), contacts({ email: 'test-tutor@example.com' })],
  },
  'no-contacts': { name: 'Реставрация книг', sections: [text('Реставрация старых книг на заказ.')] },
  'negated-amenities': { name: 'Кофейня «Дом»', sections: [text('Кофе и выпечка.'), amenities('parking', 'wifi')] },
  'no-reviews': {
    name: 'Студия «Пион»', sections: [text('Букеты.'), { type: 'reviews', title: 'Отзывы', items: [{ text: 'Прекрасные цветы' }] }],
  },
  currency: { name: 'Ателье «Иголка»', sections: [services(['Подгонка платья', '50'])] },
  'contradictory-hours': {
    name: 'Клуб «Смена»', sections: [hours('пт: выходной', 'пт: 18:00–23:00', 'сб: 10:00–20:00')],
  },
  'min-length': { name: 'Фотограф', sections: [] },
}

export function mockTransport(plan) {
  const cases = new Map(plan.map(({ case: item }) => [item.description, item.id]))
  const logs = new Map()
  return {
    authorize: async () => {},
    async generate(body) {
      const id = cases.get(body.description)
      let calls = 0
      return handleGenerate(new Request('https://experiment.invalid/generate-site', {
        method: 'POST', headers: { Authorization: 'Bearer fixture' }, body: JSON.stringify(body),
      }), {
        getUserId: async (authorization) => authorization === 'Bearer fixture' ? 'offline' : null,
        siteBelongsToUser: async () => false,
        countRuns: async () => 0,
        insertLogs: async ({ attempts, user_id: _userId, site_id: _siteId, ...run }) => {
          logs.set(run.run_id, attempts.map((stage) => ({ ...run, ...stage, latency_ms: null, created_at: null })))
        },
        askGigaChat: async (model) => {
          calls++
          // Барбершоп проходит ветку запроса исправления DSL.
          if (id === '1' && calls === 1) return { text: ':::header\nname: [ ', responseModel: model }
          if (!ANSWERS[id]) throw new Error('В заглушке отсутствует ответ на этот тест')
          return { text: serializeDsl(ANSWERS[id]), finishReason: 'stop', responseModel: model }
        },
        params: GIGACHAT_PARAMS, dailyLimit: 20, unlimitedUsers: new Set(),
      })
    },
    journal: async (runId) => logs.get(runId) ?? [],
  }
}
