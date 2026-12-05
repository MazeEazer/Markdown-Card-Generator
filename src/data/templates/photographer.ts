import type { DocumentJson } from '../../dsl/schema/document'

export const photographer = {
  "name": "Иван Петров",
  "title": "Фотограф — портреты, семейные и свадебные съёмки",
  "theme": "vercel",
  "accent": "#ffffff",
  "business": "photographer",
  "phone": "+7 900 000-00-00",
  "city": "Самара",
  "contacts": {
    "telegram": "vash_telegram",
    "instagram": "vash_instagram",
    "primary": "telegram"
  },
  "sections": [
    {
      "type": "text",
      "title": "Обо мне",
      "content": "Снимаю людей 10 лет: портреты, семьи, свадьбы. Помогу с образом и подберу локацию — студию, парк или город."
    },
    {
      "type": "cards",
      "title": "Направления",
      "items": [
        {
          "title": "Портрет",
          "description": "Индивидуальная съёмка в студии или на улице",
          "icon": "user"
        },
        {
          "title": "Семейная съёмка",
          "description": "Тёплые кадры с детьми и родителями",
          "icon": "heart"
        },
        {
          "title": "Свадьба",
          "description": "Репортаж всего дня или только прогулка",
          "icon": "star"
        }
      ]
    },
    {
      "type": "services",
      "title": "Стоимость",
      "items": [
        {
          "title": "Портретная съёмка",
          "price": "5000",
          "duration": "1 час",
          "description": "30 обработанных фото через неделю"
        },
        {
          "title": "Семейная съёмка",
          "price": "7000",
          "duration": "1,5 часа",
          "description": "50 обработанных фото, можно с питомцами"
        },
        {
          "title": "Свадьба",
          "price": "от 30000",
          "description": "Цена зависит от продолжительности и локаций"
        }
      ]
    },
    {
      "type": "hours",
      "title": "Когда снимаю",
      "lines": [
        "ежедневно: 9:00–21:00"
      ]
    },
    {
      "type": "reviews",
      "title": "Отзывы",
      "items": [
        {
          "author": "Имя клиента",
          "text": "Вставьте сюда настоящий отзыв клиента",
          "rating": "5"
        }
      ]
    },
    {
      "type": "accordion",
      "title": "Вопросы",
      "items": [
        {
          "title": "Как забронировать дату?",
          "content": "Напишите в Telegram — согласуем дату и место, бронь по предоплате 30%."
        },
        {
          "title": "Когда будут готовы фото?",
          "content": "Портретная и семейная съёмка — через неделю, свадьба — через 3–4 недели."
        }
      ]
    },
    {
      "type": "contacts",
      "title": "Контакты"
    }
  ]
} satisfies DocumentJson
