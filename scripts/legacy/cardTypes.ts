import type { DocumentJson, SectionJson } from '../../src/document/schema/document.ts'
import type { ThemeName } from '../../src/document/schema/header.ts'
import type { HoursRow } from '../../src/document/domain/hours.ts'

export interface TableData {
  headers: string[]
  rows: string[][]
}

interface CodeBlockData {
  lang: string
  code: string
}

type CardLink = NonNullable<DocumentJson['links']>[number]
type AccordionItem = Extract<SectionJson, { type: 'accordion' }>['items'][number]
type ServiceItem = Extract<SectionJson, { type: 'services' }>['items'][number]
type AmenityItem = Extract<SectionJson, { type: 'amenities' }>['items'][number]

interface ReviewItem {
  author: string
  text: string
  rating?: number
  date?: string
}

interface CardGridItem {
  title: string
  description: string
  icon?: string
  url?: string
  tags?: string[]
}

export type CardSection = { title: string; content: string } & (
  | { type: 'text' }
  | { type: 'table'; table: TableData }
  | { type: 'accordion'; accordion: AccordionItem[] }
  | { type: 'code-block'; code: CodeBlockData }
  | { type: 'card-grid'; cards: CardGridItem[] }
  | { type: 'contacts' }
  | { type: 'services'; services: ServiceItem[] }
  | { type: 'hours'; hours: HoursRow[] }
  | { type: 'reviews'; reviews: ReviewItem[] }
  | { type: 'amenities'; amenities: AmenityItem[] }
  | { type: 'map'; map: { address?: string } }
)

export type CardData = Omit<DocumentJson, 'title' | 'theme' | 'accent' | 'links' | 'sections'> & {
  title: string
  theme: ThemeName | 'auto'
  accent: string
  links: CardLink[]
  sections: CardSection[]
}
