import { z } from 'zod'
import { BLOCKS } from './blocks.ts'
import { frontmatterSchema } from './frontmatter.ts'

// Схема ответа модели использует те же поля блоков, что разбор Markdown и редактор.

const title = z.string().meta({ description: 'Название раздела' })

export const sectionSchema = z.discriminatedUnion('type', [
  z
    .strictObject({
      type: z.literal('text'),
      title,
      content: z.string().meta({ description: 'Текст раздела, можно Markdown: **жирный**, списки через «- »' }),
    })
    .meta({ description: 'Раздел с текстом' }),
  z
    .strictObject({
      type: z.literal('table'),
      title,
      headers: z.array(z.string()).meta({ description: 'Заголовки столбцов' }),
      rows: z.array(z.array(z.string())).meta({ description: 'Строки таблицы' }),
    })
    .meta({ description: 'Таблица, например цены' }),
  z
    .strictObject({
      type: z.literal('cards'),
      title,
      items: z.array(BLOCKS.cards.item.omit({ link: true })),
    })
    .meta({ description: BLOCKS.cards.description }),
  z
    .strictObject({
      type: z.literal('accordion'),
      title,
      items: z.array(BLOCKS.accordion.item),
    })
    .meta({ description: BLOCKS.accordion.description }),
  z
    .strictObject({
      type: z.literal('code'),
      title,
      ...BLOCKS.code.attrs.shape,
      code: z.string().meta({ description: 'Текст кода' }),
    })
    .meta({ description: BLOCKS.code.description }),
  z
    .strictObject({ type: z.literal('services'), title, items: z.array(BLOCKS.services.item) })
    .meta({ description: BLOCKS.services.description }),
  z
    .strictObject({
      type: z.literal('hours'),
      title,
      lines: z
        .array(z.string())
        .meta({ description: BLOCKS.hours.body }),
    })
    .meta({ description: BLOCKS.hours.description }),
  z
    .strictObject({ type: z.literal('reviews'), title, items: z.array(BLOCKS.reviews.item) })
    .meta({ description: BLOCKS.reviews.description }),
  z
    .strictObject({ type: z.literal('amenities'), title, items: z.array(BLOCKS.amenities.item) })
    .meta({ description: BLOCKS.amenities.description }),
  z
    .strictObject({ type: z.literal('map'), title, ...BLOCKS.map.item.shape })
    .meta({ description: BLOCKS.map.description }),
  z.strictObject({ type: z.literal('contacts'), title }).meta({ description: BLOCKS.contacts.description }),
])

export const documentSchema = z
  .strictObject({
    ...frontmatterSchema.omit({ location: true }).shape,
    sections: z.array(sectionSchema).meta({ description: 'Разделы сайта по порядку' }),
  })
  .meta({ description: 'Сайт целиком: поля шапки и разделы' })

// Сохранённые сайты могут содержать поле location из старых шаблонов.
export const storedDocumentSchema = documentSchema.extend({ location: frontmatterSchema.shape.location })
export type DocumentJson = z.infer<typeof storedDocumentSchema>
export type SectionJson = z.infer<typeof sectionSchema>
