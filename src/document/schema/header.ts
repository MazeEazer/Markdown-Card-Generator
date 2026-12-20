import { z } from 'zod'
import { iconSchema } from './icons.ts'

export const textField = (description: string, example: string) => z.string().meta({ description, examples: [example] })

// Поля шапки документа. Описания идут в подсказки редактора и в промпт для нейросети.

const THEMES = {
  glass: 'стекло: полупрозрачные карточки на цветном фоне',
  minimal: 'минимализм: светлый фон, много воздуха',
  noir: 'тёмная, контрастная',
  vercel: 'строгая чёрно-белая, технологичная',
} as const

export type ThemeName = keyof typeof THEMES
export const THEME_NAMES = Object.keys(THEMES) as ThemeName[]

export const BUSINESSES = {
  barbershop: 'барбершоп, парикмахерская',
  tutor: 'репетитор, преподаватель',
  nails: 'мастер маникюра',
  photographer: 'фотограф',
  other: 'другое',
} as const

export type BusinessName = keyof typeof BUSINESSES

export const BUSINESS_NAMES = Object.keys(BUSINESSES) as BusinessName[]

/** Способы связи помимо звонка. */
const CONTACTS = {
  telegram: 'имя пользователя в Telegram, без @ и ссылки',
  whatsapp: 'номер телефона, привязанный к WhatsApp',
  vk: 'короткое имя страницы ВКонтакте',
  max: 'ссылка на профиль в MAX: в приложении откройте профиль → значок QR-кода → «Поделиться»',
  instagram: 'имя пользователя в Instagram',
  email: 'адрес электронной почты',
  website: 'ссылка на другой сайт',
} as const

export type ContactName = keyof typeof CONTACTS

export const CONTACT_NAMES = Object.keys(CONTACTS) as ContactName[]

export const linkSchema = z
  .strictObject({
    label: textField('Подпись ссылки', 'Telegram'),
    url: textField('Адрес ссылки', 'https://t.me/barber_ivan'),
    icon: iconSchema.optional(),
  })
  .meta({ description: 'Ссылка в шапке сайта' })

export const contactsSchema = z
  .strictObject({
    phone: textField('Телефон для звонков', '+7 999 123-45-67').optional(),
    telegram: textField(CONTACTS.telegram, 'barber_ivan').optional(),
    whatsapp: textField(CONTACTS.whatsapp, '+7 999 123-45-67').optional(),
    vk: textField(CONTACTS.vk, 'barber_samara').optional(),
    max: textField(CONTACTS.max, 'https://max.ru/u/f9LHodD0cOKGmHmt').optional(),
    instagram: textField(CONTACTS.instagram, 'barber.ivan').optional(),
    email: z.email().meta({ description: CONTACTS.email, examples: ['hello@example.ru'] }).optional(),
    website: z.url().meta({ description: CONTACTS.website, examples: ['https://example.ru'] }).optional(),
  })
  .meta({ description: 'Мессенджеры и соцсети: имена пользователей и номера, ссылки сайт строит сам' })

export const headerSchema = z
  .strictObject({
    name: textField('Название бизнеса или имя мастера — главный заголовок сайта', 'Барбершоп «Борода»'),
    title: textField('Короткое описание под названием', 'Мужские стрижки и уход за бородой').optional(),
    theme: z
      .enum([...THEME_NAMES, 'auto'])
      .meta({
        description: `Оформление сайта: ${THEME_NAMES.map((name) => `${name} — ${THEMES[name]}`).join('; ')}; auto — подобрать автоматически`,
        examples: ['noir'],
      })
      .optional(),
    accent: z
      .string()
      .regex(/^(auto|#[0-9a-fA-F]{3}([0-9a-fA-F]{3})?)$/)
      .meta({ description: 'Основной цвет в формате "#rrggbb" (в кавычках!) или auto', examples: ['#c0392b'] })
      .optional(),
    avatar: z.url().meta({ description: 'Ссылка на фото или логотип', examples: ['https://example.ru/logo.png'] }).optional(),
    links: z.array(linkSchema).meta({ description: 'Дополнительные ссылки в шапке сайта' }).optional(),
  })
  .meta({ description: 'Шапка сайта' })
