import { z } from 'zod'
import { sectionSchema as currentSections } from '../../src/document/schema/document.ts'
import { BUSINESS_NAMES, CONTACT_NAMES, contactsSchema as channels, headerSchema as currentHeader } from '../../src/document/schema/header.ts'

export const contactsSchema = channels.omit({ phone: true }).extend({
  primary: z.enum([...CONTACT_NAMES, 'phone']).optional(),
})

export const headerSchema = currentHeader.extend({
  location: z.string().optional(),
  business: z.enum(BUSINESS_NAMES).optional(),
  phone: channels.shape.phone,
  address: z.string().optional(),
  city: z.string().optional(),
  currency: z.literal('RUB').optional(),
  contacts: contactsSchema.optional(),
})

export const mapSchema = z.strictObject({ address: z.string().optional() })
export const sectionSchema = z.discriminatedUnion('type', [
  ...currentSections.options.filter(({ shape }) => !['map', 'contacts'].includes(shape.type.value)),
  mapSchema.extend({ type: z.literal('map'), title: z.string() }),
  z.strictObject({ type: z.literal('contacts'), title: z.string() }),
])

export const storedDocumentSchema = headerSchema.extend({ sections: z.array(sectionSchema) })
export type DocumentJson = z.infer<typeof storedDocumentSchema>
export type SectionJson = z.infer<typeof sectionSchema>
