// Пример из первого промпта, оставлен для регрессии на заглушки.
import { documentSchema } from '../../../src/dsl/schema/document.ts'

export const EXAMPLE_JSON = documentSchema.parse({
  "name": "Барбершоп «Борода»",
  "title": "чем занимаетесь, коротко — из описания",
  "theme": "noir",
  "business": "barbershop",
  "phone": "+7 900 000-00-00",
  "address": "улица и дом — из описания",
  "city": "город — из описания",
  "currency": "RUB",
  "contacts": {
    "telegram": "vash_telegram",
    "whatsapp": "+7 900 000-00-00",
    "primary": "telegram"
  },
  "sections": [
    {
      "type": "text",
      "title": "О нас",
      "content": "Текст о бизнесе своими словами, без новых фактов — из описания"
    },
    {
      "type": "services",
      "title": "Услуги и цены",
      "items": [
        {
          "title": "Название услуги 1 — из описания",
          "price": "1500",
          "duration": "60 мин",
          "description": "Что входит в услугу 1 — из описания"
        },
        {
          "title": "Название услуги 2 — из описания",
          "price": "от 800"
        }
      ]
    },
    {
      "type": "hours",
      "title": "Часы работы",
      "lines": [
        "пн–пт: 10:00–20:00",
        "сб: 11:00–18:00",
        "вс: выходной"
      ]
    },
    {
      "type": "accordion",
      "title": "Вопросы",
      "items": [
        {
          "title": "Вопрос 1 — из описания",
          "content": "Ответ 1 — из описания"
        },
        {
          "title": "Вопрос 2 — из описания",
          "content": "Ответ 2 — из описания"
        }
      ]
    },
    {
      "type": "map",
      "title": "Как добраться"
    },
    {
      "type": "contacts",
      "title": "Контакты"
    }
  ]
})
