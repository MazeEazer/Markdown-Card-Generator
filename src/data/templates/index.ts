// Стартовые шаблоны сайта по нишам: выбираются при создании сайта.
import type { DocumentJson } from '../../document/schema/document'
import type { BusinessName } from '../../document/schema/header'

export interface SiteTemplate {
  id: BusinessName | 'empty'
  label: string
  description: string
  document: DocumentJson
}

export const barbershop: DocumentJson = {
  name: "Барбершоп «Борода»",
  title: "Мужские стрижки и уход за бородой",
  theme: "noir",
  accent: "#cb5d51",
  business: "barbershop",
  phone: "+7 900 000-00-00",
  address: "ул. Ленина, 1",
  city: "Самара",
  contacts: { telegram: "vash_telegram", whatsapp: "+7 900 000-00-00", primary: "telegram" },
  sections: [
    {
      type: "text",
      title: "О нас",
      content: "Стрижём мужчин и мальчиков с 2015 года. Работаем без спешки: на каждого гостя — час, чай или кофе в подарок.",
    },
    {
      type: "services",
      title: "Услуги и цены",
      items: [
        {
          title: "Мужская стрижка",
          price: "1500",
          duration: "60 мин",
          description: "Машинкой и ножницами, мытьё головы и укладка",
        },
        {
          title: "Оформление бороды",
          price: "800",
          duration: "30 мин",
          description: "Моделирование, горячее полотенце, уход маслом",
        },
        {
          title: "Стрижка + борода",
          price: "2100",
          duration: "90 мин",
          description: "Комплекс со скидкой",
        },
        {
          title: "Детская стрижка",
          price: "900",
          duration: "40 мин",
          description: "Для мальчиков до 12 лет",
        },
      ],
    },
    { type: "hours", title: "Часы работы", lines: ["пн–пт: 10:00–21:00", "сб, вс: 11:00–19:00"] },
    {
      type: "reviews",
      title: "Отзывы",
      items: [
        {
          author: "Имя клиента",
          text: "Вставьте сюда настоящий отзыв клиента — например, из Яндекс Карт или 2ГИС",
          rating: "5",
        },
      ],
    },
    {
      type: "accordion",
      title: "Вопросы",
      items: [
        {
          title: "Нужна ли запись заранее?",
          content: "Лучше записаться за день — напишите в Telegram. Если окно свободно, примем и без записи.",
        },
        { title: "Можно ли оплатить картой?", content: "Да, принимаем карты и СБП." },
      ],
    },
    { type: "map", title: "Как добраться" },
    { type: "contacts", title: "Контакты" },
  ],
}

const nails: DocumentJson = {
  name: "Студия маникюра «Ноготок»",
  title: "Маникюр, педикюр и покрытие гель-лаком",
  theme: "glass",
  accent: "#8e44ad",
  business: "nails",
  phone: "+7 900 000-00-00",
  address: "ул. Ленина, 1",
  city: "Самара",
  contacts: { telegram: "vash_telegram", whatsapp: "+7 900 000-00-00", vk: "vasha_stranica", primary: "whatsapp" },
  sections: [
    {
      type: "text",
      title: "О студии",
      content: "Уютная студия в центре города. Стерилизуем инструменты в сухожаре, используем одноразовые пилки.",
    },
    {
      type: "services",
      title: "Услуги и цены",
      items: [
        {
          title: "Маникюр без покрытия",
          price: "1000",
          duration: "60 мин",
          description: "Обработка кутикулы и придание формы",
        },
        {
          title: "Маникюр с покрытием гель-лаком",
          price: "2000",
          duration: "120 мин",
          description: "Однотонное покрытие, держится 3–4 недели",
        },
        { title: "Дизайн", price: "от 100", description: "Цена за ноготь, зависит от сложности" },
        {
          title: "Педикюр с покрытием",
          price: "2500",
          duration: "120 мин",
          description: "Аппаратный педикюр и гель-лак",
        },
      ],
    },
    { type: "hours", title: "Часы работы", lines: ["ежедневно: 10:00–21:00"] },
    {
      type: "reviews",
      title: "Отзывы",
      items: [
        {
          author: "Имя клиента",
          text: "Вставьте сюда настоящий отзыв клиента — например, из Яндекс Карт или ВКонтакте",
          rating: "5",
        },
      ],
    },
    {
      type: "accordion",
      title: "Вопросы",
      items: [
        {
          title: "Сколько держится покрытие?",
          content: "3–4 недели. Если покрытие отколется в первую неделю — исправим бесплатно.",
        },
        {
          title: "Можно ли прийти со своим дизайном?",
          content: "Да, пришлите фото в WhatsApp — оценим сложность и время.",
        },
      ],
    },
    { type: "map", title: "Как добраться" },
    { type: "contacts", title: "Контакты" },
  ],
}

const photographer: DocumentJson = {
  name: "Иван Петров",
  title: "Фотограф — портреты, семейные и свадебные съёмки",
  theme: "vercel",
  accent: "#ffffff",
  business: "photographer",
  phone: "+7 900 000-00-00",
  city: "Самара",
  contacts: { telegram: "vash_telegram", instagram: "vash_instagram", primary: "telegram" },
  sections: [
    {
      type: "text",
      title: "Обо мне",
      content: "Снимаю людей 10 лет: портреты, семьи, свадьбы. Помогу с образом и подберу локацию — студию, парк или город.",
    },
    {
      type: "cards",
      title: "Направления",
      items: [
        { title: "Портрет", description: "Индивидуальная съёмка в студии или на улице", icon: "user" },
        { title: "Семейная съёмка", description: "Тёплые кадры с детьми и родителями", icon: "heart" },
        { title: "Свадьба", description: "Репортаж всего дня или только прогулка", icon: "star" },
      ],
    },
    {
      type: "services",
      title: "Стоимость",
      items: [
        {
          title: "Портретная съёмка",
          price: "5000",
          duration: "1 час",
          description: "30 обработанных фото через неделю",
        },
        {
          title: "Семейная съёмка",
          price: "7000",
          duration: "1,5 часа",
          description: "50 обработанных фото, можно с питомцами",
        },
        {
          title: "Свадьба",
          price: "от 30000",
          description: "Цена зависит от продолжительности и локаций",
        },
      ],
    },
    { type: "hours", title: "Когда снимаю", lines: ["ежедневно: 9:00–21:00"] },
    {
      type: "reviews",
      title: "Отзывы",
      items: [
        { author: "Имя клиента", text: "Вставьте сюда настоящий отзыв клиента", rating: "5" },
      ],
    },
    {
      type: "accordion",
      title: "Вопросы",
      items: [
        {
          title: "Как забронировать дату?",
          content: "Напишите в Telegram — согласуем дату и место, бронь по предоплате 30%.",
        },
        {
          title: "Когда будут готовы фото?",
          content: "Портретная и семейная съёмка — через неделю, свадьба — через 3–4 недели.",
        },
      ],
    },
    { type: "contacts", title: "Контакты" },
  ],
}

const tutor: DocumentJson = {
  name: "Анна Смирнова",
  title: "Репетитор по математике, ОГЭ и ЕГЭ",
  theme: "minimal",
  accent: "#2563eb",
  business: "tutor",
  phone: "+7 900 000-00-00",
  city: "Самара",
  contacts: { telegram: "vash_telegram", whatsapp: "+7 900 000-00-00", primary: "telegram" },
  sections: [
    {
      type: "text",
      title: "Обо мне",
      content: "Преподаю математику 8 лет. Готовлю к ОГЭ и ЕГЭ, помогаю подтянуть школьную программу с 5 по 11 класс. Занятия онлайн или у меня дома.",
    },
    {
      type: "services",
      title: "Занятия и цены",
      items: [
        {
          title: "Пробное занятие",
          price: "бесплатно",
          duration: "30 мин",
          description: "Знакомимся, определяем уровень и составляем план",
        },
        {
          title: "Индивидуальное занятие",
          price: "1500",
          duration: "60 мин",
          description: "Школьная программа 5–11 класс, онлайн или очно",
        },
        {
          title: "Подготовка к ОГЭ/ЕГЭ",
          price: "1800",
          duration: "90 мин",
          description: "Разбор заданий, пробные варианты, домашние задания с проверкой",
        },
      ],
    },
    {
      type: "hours",
      title: "Расписание",
      lines: ["пн–пт: 15:00–21:00", "сб: 10:00–16:00", "вс: выходной"],
    },
    {
      type: "reviews",
      title: "Отзывы",
      items: [
        {
          author: "Имя ученика или родителя",
          text: "Вставьте сюда настоящий отзыв — например, из сообщений учеников или родителей",
          rating: "5",
        },
      ],
    },
    {
      type: "accordion",
      title: "Вопросы",
      items: [
        {
          title: "Как проходят онлайн-занятия?",
          content: "В Zoom или Яндекс Телемосте с интерактивной доской. Нужен только компьютер или планшет.",
        },
        { title: "Можно ли перенести занятие?", content: "Да, если предупредить за сутки." },
      ],
    },
    { type: "contacts", title: "Контакты" },
  ],
}

const empty: DocumentJson = {
  name: 'Название',
  title: 'Чем вы занимаетесь — одной строкой',
  sections: [{ type: 'text', title: 'О нас', content: 'Расскажите о себе: чем занимаетесь, сколько лет, чем отличаетесь.' }],
}

export const TEMPLATES: SiteTemplate[] = [
  { id: 'barbershop', label: 'Барбершоп', description: 'Услуги, часы работы, карта, запись в Telegram', document: barbershop },
  { id: 'nails', label: 'Маникюр', description: 'Прайс, часы работы, карта, запись в WhatsApp', document: nails },
  { id: 'tutor', label: 'Репетитор', description: 'Занятия и цены, расписание, вопросы', document: tutor },
  { id: 'photographer', label: 'Фотограф', description: 'Направления, стоимость съёмки, отзывы', document: photographer },
  { id: 'empty', label: 'Пустой сайт', description: 'Только название и раздел «О нас»', document: empty },
]

/** Шаблон по умолчанию — в редакторе до выбора сайта и по кнопке «Пример». */
export const DEFAULT_TEMPLATE = barbershop

export function templateDocument(id: SiteTemplate['id'], name: string): DocumentJson {
  const { document } = TEMPLATES.find((item) => item.id === id) ?? TEMPLATES[0]
  return { ...document, name: name.trim() || document.name }
}
