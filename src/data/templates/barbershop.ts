import type { DocumentJson } from '../../dsl/schema/document'

export const barbershop = {
  "name": "Барбершоп «Борода»",
  "title": "Мужские стрижки и уход за бородой",
  "theme": "noir",
  "accent": "#cb5d51",
  "business": "barbershop",
  "phone": "+7 900 000-00-00",
  "address": "ул. Ленина, 1",
  "city": "Самара",
  "contacts": {
    "telegram": "vash_telegram",
    "whatsapp": "+7 900 000-00-00",
    "primary": "telegram"
  },
  "sections": [
    {
      "type": "text",
      "title": "О нас",
      "content": "Стрижём мужчин и мальчиков с 2015 года. Работаем без спешки: на каждого гостя — час, чай или кофе в подарок."
    },
    {
      "type": "services",
      "title": "Услуги и цены",
      "items": [
        {
          "title": "Мужская стрижка",
          "price": "1500",
          "duration": "60 мин",
          "description": "Машинкой и ножницами, мытьё головы и укладка"
        },
        {
          "title": "Оформление бороды",
          "price": "800",
          "duration": "30 мин",
          "description": "Моделирование, горячее полотенце, уход маслом"
        },
        {
          "title": "Стрижка + борода",
          "price": "2100",
          "duration": "90 мин",
          "description": "Комплекс со скидкой"
        },
        {
          "title": "Детская стрижка",
          "price": "900",
          "duration": "40 мин",
          "description": "Для мальчиков до 12 лет"
        }
      ]
    },
    {
      "type": "hours",
      "title": "Часы работы",
      "lines": [
        "пн–пт: 10:00–21:00",
        "сб, вс: 11:00–19:00"
      ]
    },
    {
      "type": "reviews",
      "title": "Отзывы",
      "items": [
        {
          "author": "Имя клиента",
          "text": "Вставьте сюда настоящий отзыв клиента — например, из Яндекс Карт или 2ГИС",
          "rating": "5"
        }
      ]
    },
    {
      "type": "accordion",
      "title": "Вопросы",
      "items": [
        {
          "title": "Нужна ли запись заранее?",
          "content": "Лучше записаться за день — напишите в Telegram. Если окно свободно, примем и без записи."
        },
        {
          "title": "Можно ли оплатить картой?",
          "content": "Да, принимаем карты и СБП."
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
} satisfies DocumentJson
