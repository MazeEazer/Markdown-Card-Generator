import type { DocumentJson, SectionJson } from '../schema/document.ts'
import type { BusinessName } from '../schema/frontmatter.ts'
import { letters } from '../words.ts'
import { profileOf, type Slot } from './index.ts'

export const BUSINESS_FIXED = 'business-fixed'
export const PROFILE_SECTIONS = 'profile-sections'
export const PROFILE_STYLE = 'profile-style'

const HEAD_SLOTS = new Set<Slot>(['about', 'services', 'hours'])

export const STYLE_WORDS = new RegExp(
  '(?<![\\p{L}])(?:темн|светл|минимал|ярк|цвет|оттенк|пастел|нейтральн|строг|монохром|контрастн|розов|красн|оранж|желт|зелен|голуб|фиолет|сиренев|бордов|черн|золот|серебр|бежев|коричнев|син(?:ий|яя|ее|ие|его|ей|ем|их|им)|бел(?:ый|ая|ое|ые|ого|ой|ым)|стиль сайта|тема сайта|noir|glass|vercel)',
  'iu',
)

function slotOf(section: SectionJson): Slot | undefined {
  switch (section.type) {
    case 'text': return 'about'
    case 'services':
    case 'hours':
    case 'reviews':
    case 'accordion':
    case 'map':
    case 'contacts': return section.type
  }
}

export function applyNicheProfile(
  document: DocumentJson,
  requested: BusinessName | undefined,
  description: string,
  fixed: string[],
): void {
  const inferred = profileOf(document.business)
  const business = requested ?? (inferred && inferred.business !== 'other' && !inferred.matches(description)
    ? 'other'
    : document.business)
  if (business !== document.business) {
    document.business = business
    fixed.push(BUSINESS_FIXED)
  }

  const profile = profileOf(business)
  if (!profile) return
  const taken = new Set<Slot>()
  const sections = document.sections.map((section) => {
    const slot = slotOf(section)
    const index = profile.sections.findIndex((entry) => entry.slot === slot)
    if (!slot || taken.has(slot) || index < 0) return { section, order: profile.sections.length, title: section.title }
    taken.add(slot)
    return {
      section,
      order: HEAD_SLOTS.has(slot) ? index : profile.sections.length + index + 1,
      title: profile.renameSections ? profile.sections[index].title : section.title,
    }
  }).sort((a, b) => a.order - b.order)

  if (sections.some(({ section, title }, index) => section !== document.sections[index] || title !== section.title)) {
    document.sections = sections.map(({ section, title }) => ({ ...section, title }))
    fixed.push(PROFILE_SECTIONS)
  }

  const named = STYLE_WORDS.test(letters(description))
  const theme = named && document.theme && document.theme !== 'auto' ? document.theme : profile.theme ?? document.theme
  const accent = named && document.accent && document.accent !== 'auto' ? document.accent : profile.accent ?? document.accent
  if (theme !== document.theme || accent !== document.accent) {
    document.theme = theme
    document.accent = accent
    fixed.push(PROFILE_STYLE)
  }
}
