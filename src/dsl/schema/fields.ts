import { z } from 'zod'

export const textField = (description: string, example: string) => z.string().meta({ description, examples: [example] })

export function unwrap(schema: z.ZodType): z.ZodType {
  return schema instanceof z.ZodOptional ? schema.unwrap() as z.ZodType : schema
}

export function enumOptions(schema: z.ZodType): string[] | null {
  const field = unwrap(schema)
  return field instanceof z.ZodEnum ? field.options.filter((value) => typeof value === 'string') : null
}
