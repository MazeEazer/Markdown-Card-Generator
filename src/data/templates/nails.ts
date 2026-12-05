import type { DocumentJson } from '../../dsl/schema/document'

export const nails = {
  "name": "Студия маникюра «Ноготок»",
  "title": "Маникюр, педикюр и покрытие гель-лаком",
  "theme": "glass",
  "accent": "#8e44ad",
  "business": "nails",
  "phone": "+7 900 000-00-00",
  "address": "ул. Ленина, 1",
  "city": "Самара",
  "contacts": {
    "telegram": "vash_telegram",
    "whatsapp": "+7 900 000-00-00",
    "vk": "vasha_stranica",
    "primary": "whatsapp"
  },
  "sections": [
    {
      "type": "text",
      "title": "О студии",
      "content": "Уютная студия в центре города. Стерилизуем инструменты в сухожаре, используем одноразовые пилки."
    },
    {
      "type": "services",
      "title": "Услуги и цены",
      "items": [
        {
          "title": "Маникюр без покрытия",
          "price": "1000",
          "duration": "60 мин",
          "description": "Обработка кутикулы и придание формы"
        },
        {
          "title": "Маникюр с покрытием гель-лаком",
          "price": "2000",
          "duration": "120 мин",
          "description": "Однотонное покрытие, держится 3–4 недели"
        },
        {
          "title": "Дизайн",
          "price": "от 100",
          "description": "Цена за ноготь, зависит от сложности"
        },
        {
          "title": "Педикюр с покрытием",
          "price": "2500",
          "duration": "120 мин",
          "description": "Аппаратный педикюр и гель-лак"
        }
      ]
    },
    {
      "type": "hours",
      "title": "Часы работы",
      "lines": [
        "ежедневно: 10:00–21:00"
      ]
    },
    {
      "type": "reviews",
      "title": "Отзывы",
      "items": [
        {
          "author": "Имя клиента",
          "text": "Вставьте сюда настоящий отзыв клиента — например, из Яндекс Карт или ВКонтакте",
          "rating": "5"
        }
      ]
    },
    {
      "type": "accordion",
      "title": "Вопросы",
      "items": [
        {
          "title": "Сколько держится покрытие?",
          "content": "3–4 недели. Если покрытие отколется в первую неделю — исправим бесплатно."
        },
        {
          "title": "Можно ли прийти со своим дизайном?",
          "content": "Да, пришлите фото в WhatsApp — оценим сложность и время."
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
