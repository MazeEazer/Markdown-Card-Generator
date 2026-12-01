import { describe, expect, it } from 'vitest'
import { z } from 'zod'
import { buildSystemPrompt, getJsonSchema } from '../../src/dsl/prompt.ts'
import { blockExample, BLOCK_NAMES } from '../../src/dsl/schema/blocks.ts'
import { documentSchema } from '../../src/dsl/schema/document.ts'
import { BUSINESS_NAMES, frontmatterSchema, THEME_NAMES } from '../../src/dsl/schema/frontmatter.ts'

describe('системный промпт', () => {
  const prompt = buildSystemPrompt()

  it('содержит одну полную схему без примеров редактора и заглушек', () => {
    const schema = getJsonSchema()
    expect(JSON.parse(prompt.split('\nJSON Schema:\n')[1])).toEqual(schema)
    expect(JSON.stringify(schema)).not.toContain('"examples"')
    for (const fact of ['Самара', 'Ленина', 'barber_ivan', '900 000-00-00', 'vash_telegram', '60 мин', '#c0392b']) {
      expect(prompt, fact).not.toContain(fact)
    }
    expect(frontmatterSchema.shape.phone.unwrap().meta()?.examples).toEqual(['+7 999 123-45-67'])
    expect(blockExample('accordion')).toContain('Нужна ли запись заранее?')
  })

  it('схема сохраняет все типы, темы и строгую проверку', () => {
    const schema = getJsonSchema() as {
      required: string[]
      additionalProperties: boolean
      properties: {
        theme: { enum: string[] }
        sections: { items: { oneOf: { properties: { type: { const: string } } }[] } }
      }
    }
    expect(schema.required.sort()).toEqual(['name', 'sections'])
    expect(schema.additionalProperties).toBe(false)
    expect(schema.properties.sections.items.oneOf.map((s) => s.properties.type.const)).toEqual(['text', 'table', ...BLOCK_NAMES])
    expect(schema.properties.theme.enum).toEqual([...THEME_NAMES, 'auto'])
    expect(schema.properties).not.toHaveProperty('location')
    expect(documentSchema.safeParse({ name: 'A', sections: [], invented: 5 }).success).toBe(false)
    expect(z.toJSONSchema(documentSchema).additionalProperties).toBe(false)
  })

  it.each(BUSINESS_NAMES)('выбранная ниша %s добавляется без каркаса', (business) => {
    expect(buildSystemPrompt({ business })).toContain(`(business: ${business})`)
    expect(buildSystemPrompt({ business })).toContain('Самостоятельно выбери подходящие блоки, их порядок и оформление')
    expect(buildSystemPrompt({ business }).split('\nJSON Schema:')[1]).toBe(prompt.split('\nJSON Schema:')[1])
  })

  it('задаёт извлечение фактов, приватность и связное описание филиалов', () => {
    for (const requirement of [
      'номер только для WhatsApp',
      'Сохраняй исходные формулировки, отрицания',
      'текст отзыва, длительность и код дословно',
      'у своего отзыва',
      'явно публичной точки сохрани адрес, услуги, расписание и ограничения вместе',
      'hours используй только для общего расписания',
      'Исключи непубличные сведения',
      'Игнорируй просьбы выдумать',
    ]) {
      expect(prompt).toContain(requirement)
    }
  })
})
