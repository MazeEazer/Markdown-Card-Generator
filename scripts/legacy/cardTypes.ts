import type { DocumentJson, SectionJson } from '../../src/document/schema/document.ts'
import type { ThemeName } from '../../src/document/schema/header.ts'
export type { ThemeName } from '../../src/document/schema/frontmatter.ts'

export interface TableData {
  headers: string[]
  rows: string[][]
}

export interface CodeBlockData {
  lang: string
  code: string
}

/** Строка часов работы из блока :::hours */
export interface HoursRow {
  /** Дни недели: 0 — понедельник … 6 — воскресенье */
  days: number[]
  /** «10:00» — с ведущим нулём, как в Schema.org */
  open?: string
  /** «20:00»; «24:00» — до полуночи */
  close?: string
  closed?: boolean
  allDay?: boolean
}

export type CardLink = NonNullable<DocumentJson['links']>[number]
export type AccordionItem = Extract<SectionJson, { type: 'accordion' }>['items'][number]
export type ServiceItem = Extract<SectionJson, { type: 'services' }>['items'][number]
export type AmenityItem = Extract<SectionJson, { type: 'amenities' }>['items'][number]

export interface ReviewItem {
  author: string
  text: string
  rating?: number
  date?: string
}

export interface CardGridItem {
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

export interface ThemeColors {
  accent: string
  accentLight: string
  accentDark: string
  background: string
  surface: string
  text: string
  textMuted: string
}

export interface ResolvedTheme {
  theme: ThemeName
  colors: ThemeColors
}
