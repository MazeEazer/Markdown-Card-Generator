import { z } from 'zod'
import { textField } from './header.ts'
import { AMENITY_LIST } from './amenities.ts'
import { iconSchema } from './icons.ts'

// Общие схемы секций для генерации и визуального редактора.

export interface BlockDefinition {
  /** Название для человека: в подсказках и справке */
  label: string
  description: string
  /** Дополнительные поля секции. */
  attrs?: z.ZodObject
  /** Поля одного элемента; null — у блока нет элементов (code, contacts) */
  item: z.ZodObject | null
  /** Описание формата содержимого для промпта. */
  body?: string
}

export const BLOCKS = {
  cards: {
    label: 'Карточки',
    description: 'Сетка карточек: работы, преимущества, направления',
    item: z
      .strictObject({
        title: textField('Заголовок карточки', 'Мужская стрижка'),
        description: textField('Текст карточки', 'Машинкой и ножницами, мытьё головы').optional(),
        icon: iconSchema.optional(),
        url: z.url().meta({ description: 'Ссылка — карточка становится кликабельной', examples: ['https://t.me/barber_ivan'] }).optional(),
        link: z.url().meta({ description: 'То же, что url (устаревшее)', deprecated: true }).optional(),
        tags: textField('Метки через запятую', 'мужская, классика').optional(),
      })
      .meta({ description: 'Карточка' }),
  },
  accordion: {
    label: 'Вопросы и ответы',
    description: 'Раскрывающийся список: частые вопросы, условия, правила',
    item: z
      .strictObject({
        title: textField('Вопрос', 'Нужна ли запись заранее?'),
        content: textField('Ответ', 'Лучше записаться за день, но можно и прийти без записи'),
      })
      .meta({ description: 'Вопрос и ответ' }),
  },
  code: {
    label: 'Код',
    description: 'Фрагмент программного кода с подсветкой',
    attrs: z.strictObject({
      lang: textField('Язык программирования для подсветки', 'js').optional(),
    }),
    item: null,
    body: 'Внутри — текст кода как есть.',
  },
  services: {
    label: 'Услуги',
    description: 'Услуги с ценами, длительностью и условиями',
    item: z
      .strictObject({
        title: textField('Название услуги', 'Мужская стрижка'),
        price: textField('Сумма или текст тарифа с единицей расчёта и условиями. Например, «1500», «500 ₽/час», «550 ₽ за сутки», «1600 ₽/кг», «бесплатно по средам»', '1500').optional(),
        duration: textField('Явно указанная длительность услуги. Единица расчёта остаётся в цене', 'примерно 40 мин').optional(),
        description: textField('Что входит в услугу', 'Машинкой и ножницами, мытьё головы и укладка').optional(),
      })
      .meta({ description: 'Услуга' }),
  },
  hours: {
    label: 'Часы работы',
    description: 'Часы работы по дням и отметка «Открыто до 20:00» / «Закрыто, откроемся в 10:00»',
    item: null,
    body: 'По строке на дни: «дни: время». Дни — пн, вт, ср, чт, пт, сб, вс, диапазон «пн–пт», «ежедневно», «будни», «выходные». Время — «10:00–20:00», «выходной» или «круглосуточно».',
  },
  reviews: {
    label: 'Отзывы',
    description: 'Отзывы клиентов со звёздами. Только настоящие отзывы — придумывать их нельзя',
    item: z
      .strictObject({
        author: textField('Имя клиента — только если оно есть в описании', 'Алексей').optional(),
        text: textField('Текст отзыва', 'Лучший фейд в городе, мастер не торопится'),
        rating: textField('Оценка от 1 до 5', '5').optional(),
        date: textField('Когда оставлен отзыв', 'март 2026').optional(),
      })
      .meta({ description: 'Отзыв' }),
  },
  amenities: {
    label: 'Удобства',
    description: 'Удобства для клиентов: парковка, Wi-Fi, оплата картой и т. п. Известным удобствам сайт подставляет название и иконку, остальным — название из описания и общую иконку. Только те, что названы в описании',
    item: z
      .strictObject({
        key: textField(
          `Какое удобство. Известный ключ: ${AMENITY_LIST}. Подтверждённое удобство без готового ключа назови по-русски словами из описания`,
          'parking',
        ),
        text: textField('Уточнение к удобству', 'бесплатная, 10 мест').optional(),
      })
      .meta({ description: 'Удобство' }),
  },
  map: {
    label: 'Карта',
    description: 'Карта Яндекса с адресом и кнопки «Яндекс Карты» и «2ГИС». Адрес берётся из шапки (city, address)',
    item: z
      .strictObject({
        address: z
          .string()
          .meta({ description: 'Другой адрес, если карта должна показывать не адрес из шапки', examples: ['ул. Ленина, 10'] })
          .optional(),
      })
      .meta({ description: 'Адрес для карты' }),
    body: 'Внутри ничего писать не нужно: карта показывает адрес из шапки.',
  },
  contacts: {
    label: 'Контакты',
    description:
      'Телефон, адрес и кнопки мессенджеров. Данные берутся из шапки: phone, address, city, contacts — ссылки сайт строит сам',
    item: null,
    body: 'Внутри ничего писать не нужно: блок показывает контакты из шапки.',
  },
} as const satisfies Record<string, BlockDefinition>

export type BlockName = keyof typeof BLOCKS

export const BLOCK_NAMES = Object.keys(BLOCKS) as BlockName[]
