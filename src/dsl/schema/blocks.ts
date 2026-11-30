import { z } from 'zod'
import { textField, unwrap } from './fields.ts'
import { AMENITY_KEYS, AMENITY_LIST } from './amenities.ts'
import { iconSchema } from './icons.ts'

// Блоки `:::name … :::` внутри секций. Элементы блока разделяются пустой строкой, поля — `ключ: значение`.

export interface BlockDefinition {
  /** Название для человека: в подсказках и справке */
  label: string
  description: string
  /** Атрибуты строки открытия: `:::code lang="js"` */
  attrs?: z.ZodObject
  /** Поля одного элемента; null — у блока нет элементов (code, contacts) */
  item: z.ZodObject | null
  /** Что писать внутри блока без элементов — для справки и промпта */
  body?: string
  bodyExample?: string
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
    bodyExample: `console.log('Привет!')`,
  },
  services: {
    label: 'Услуги',
    description: 'Услуги с ценами и кнопкой «Записаться», которая ведёт на главный контакт (contacts.primary)',
    item: z
      .strictObject({
        title: textField('Название услуги', 'Мужская стрижка'),
        price: textField('Цена числом, без ₽: 1500, «от 1500» или «1500–2000»; валюта — в шапке (currency)', '1500').optional(),
        duration: textField('Сколько длится', '60 мин').optional(),
        description: textField('Что входит в услугу', 'Машинкой и ножницами, мытьё головы и укладка').optional(),
      })
      .meta({ description: 'Услуга' }),
  },
  hours: {
    label: 'Часы работы',
    description: 'Часы работы по дням и отметка «Открыто до 20:00» / «Закрыто, откроемся в 10:00»',
    item: null,
    body: 'По строке на дни: «дни: время». Дни — пн, вт, ср, чт, пт, сб, вс, диапазон «пн–пт», «ежедневно», «будни», «выходные». Время — «10:00–20:00», «выходной» или «круглосуточно».',
    bodyExample: `пн–пт: 10:00–20:00
сб: 11:00–18:00
вс: выходной`,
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
    description: 'Удобства для клиентов: парковка, Wi-Fi, оплата картой и т. п. Название и иконку сайт подставляет сам. Только те, что названы в описании',
    item: z
      .strictObject({
        key: z
          .enum(AMENITY_KEYS)
          .meta({ description: `Какое удобство: ${AMENITY_LIST}`, examples: ['parking'] }),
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

/** Другие привычные имена блоков. */
export const BLOCK_ALIASES: Record<string, string> = {
  faq: 'accordion',
  questions: 'accordion',
  grid: 'cards',
}


/** Один пример для заготовки в редакторе и тестов, из примеров отдельных полей. */
export function blockExample(name: BlockName): string {
  const block: BlockDefinition = BLOCKS[name]
  const opening = name === 'code' ? ':::code lang="js"' : `:::${name}`
  if (block.bodyExample) return [opening, block.bodyExample, ':::'].join('\n')
  if (!block.item || name === 'map') return `${opening}\n:::`
  const lines = Object.entries(block.item.shape as Record<string, z.ZodType>).flatMap(([key, schema]) => {
    const examples = unwrap(schema).meta()?.examples
    const example = Array.isArray(examples) ? examples[0] : undefined
    return key === 'url' || example === undefined ? [] : [`${key}: ${example}`]
  })
  return [opening, ...lines, ':::'].join('\n')
}
