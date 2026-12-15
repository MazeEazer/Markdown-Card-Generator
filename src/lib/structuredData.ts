// Разметка для поисковиков и мессенджеров: JSON-LD Schema.org LocalBusiness, description, Open Graph.
import { contactLinks } from '../document/domain/contactLinks'
import { normalizePrice, parsePrice } from '../document/domain/price'
import { amenityDisplay } from '../document/schema/amenities'
import { parseHoursLines } from '../document/domain/hours'
import { parseRating } from '../document/domain/rating'
import type { DocumentJson } from '../document/schema/document'


const WEEKDAYS = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday']

/** Профили в соцсетях и мессенджерах — для sameAs (звонок, почта и wa.me — не профили). */
const PROFILE_KINDS = ['telegram', 'vk', 'instagram', 'max', 'website']

const isAbsoluteUrl = (url?: string) => Boolean(url && /^https?:\/\//i.test(url))

/** Сайт бизнеса, а не визитка человека: только для него LocalBusiness имеет смысл. */
function isBusinessSite(card: DocumentJson): boolean {
  return Boolean(
    card.business ||
      card.address ||
      card.sections.some((section) => ['services', 'hours', 'reviews', 'amenities', 'map', 'contacts'].includes(section.type)),
  )
}

function openingHours(card: DocumentJson): object[] {
  return card.sections.filter((section) => section.type === 'hours')
    .flatMap((section) => parseHoursLines(section.lines))
    .filter((row) => !row.closed)
    .map((row) => ({
      '@type': 'OpeningHoursSpecification',
      dayOfWeek: row.days.map((day) => `https://schema.org/${WEEKDAYS[day]}`),
      // Круглосуточно — 00:00–23:59; «24:00» Google советует писать как 23:59
      opens: row.allDay ? '00:00' : row.open,
      closes: row.allDay || row.close === '24:00' ? '23:59' : row.close,
    }))
}

function offerCatalog(card: DocumentJson, currency: string): object | undefined {
  const sections = card.sections.filter((section) => section.type === 'services')
  // Отдельные смысловые блоки могут содержать условия, которые нельзя однозначно связать с Offer.
  if (card.sections.some(({ type }) => ['text', 'table', 'accordion', 'cards'].includes(type))) return

  const itemListElement = sections.flatMap((section) => section.items.flatMap((service) => {
    const price = service.price ? parsePrice(normalizePrice(service.price) ?? service.price) : null
    const duration = service.duration?.trim()
    if (!price || !Number.isSafeInteger(price.from) || price.from <= 0 || price.atLeast || price.to !== undefined ||
      service.description?.trim() || (duration && !/^\d+(?:[.,]\d+)?\s*(?:мин\p{L}*|ч(?:ас\p{L}*)?|сек\p{L}*)\.?$/iu.test(duration))) return []
    return [{
      '@type': 'Offer',
      itemOffered: { '@type': 'Service', name: service.title },
      price: String(price.from),
      priceCurrency: currency,
    }]
  }))
  return itemListElement.length
    ? { '@type': 'OfferCatalog', name: sections[0].title || 'Услуги', itemListElement }
    : undefined
}

/** Удобства → amenityFeature (LocationFeatureSpecification): название и value: текст уточнения или true без уточнения. */
function amenityFeatures(card: DocumentJson): Record<string, unknown> {
  const features = card.sections.filter((section) => section.type === 'amenities')
    .flatMap((section) => section.items)
    .map((amenity) => {
      const { label, note } = amenityDisplay(amenity)
      return { '@type': 'LocationFeatureSpecification', name: note ? `${label} — ${note}` : label, value: amenity.text?.trim() || true }
    })
  return features.length ? { amenityFeature: features } : {}
}

function reviews(card: DocumentJson): Record<string, unknown> {
  const list = card.sections.filter((section) => section.type === 'reviews').flatMap((section) => section.items.map(({ rating, ...item }) => ({ ...item, rating: parseRating(rating ?? '') })))
  if (!list.length) return {}
  const rated = list.filter((review) => review.rating)

  return {
    review: list.map((review) => ({
      '@type': 'Review',
      ...(review.author ? { author: { '@type': 'Person', name: review.author } } : {}),
      reviewBody: review.text,
      ...(review.rating ? { reviewRating: { '@type': 'Rating', ratingValue: review.rating, bestRating: 5, worstRating: 1 } } : {}),
    })),
    ...(rated.length
      ? {
          aggregateRating: {
            '@type': 'AggregateRating',
            ratingValue: Math.round((rated.reduce((sum, review) => sum + review.rating!, 0) / rated.length) * 10) / 10,
            reviewCount: rated.length,
            bestRating: 5,
            worstRating: 1,
          },
        }
      : {}),
  }
}

const BUSINESS_TYPES: Record<string, string | string[]> = {
  barbershop: 'HairSalon',
  nails: 'NailSalon',
  tutor: ['LocalBusiness', 'EducationalOrganization'],
}

/** JSON-LD LocalBusiness из данных сайта; null — это не сайт бизнеса. */
function localBusiness(card: DocumentJson): Record<string, unknown> | null {
  if (!isBusinessSite(card)) return null
  const links = contactLinks(card).filter((link) => link.href)
  const phone = links.find((link) => link.kind === 'phone')
  const email = links.find((link) => link.kind === 'email')
  const sameAs = [...new Set(links.filter((link) => PROFILE_KINDS.includes(link.kind)).map((link) => link.href))]
  const hours = openingHours(card)
  const catalog = offerCatalog(card, card.currency ?? 'RUB')
  const description = siteDescription(card)

  return {
    '@context': 'https://schema.org',
    '@type': card.business && Object.hasOwn(BUSINESS_TYPES, card.business) ? BUSINESS_TYPES[card.business] : 'LocalBusiness',
    name: card.name,
    ...(description ? { description } : {}),
    ...(isAbsoluteUrl(card.avatar) ? { image: card.avatar } : {}),
    ...(phone ? { telephone: phone.href!.replace(/^tel:/, '') } : {}),
    ...(email ? { email: email.display } : {}),
    ...(card.address || card.city
      ? {
          address: {
            '@type': 'PostalAddress',
            ...(card.address ? { streetAddress: card.address } : {}),
            ...(card.city ? { addressLocality: card.city } : {}),
            addressCountry: 'RU',
          },
        }
      : {}),
    ...(hours.length ? { openingHoursSpecification: hours } : {}),
    ...(catalog ? { hasOfferCatalog: catalog } : {}),
    ...reviews(card),
    ...amenityFeatures(card),
    ...(card.business === 'photographer' ? { knowsAbout: ['Фотосъёмка'] } : {}),
    ...(sameAs.length ? { sameAs } : {}),
  }
}

/** Убирает разметку Markdown для краткого описания. */
function plainText(markdown: string): string {
  return markdown
    .replace(/^#+\s*/gm, '')
    .replace(/[*_`>|]/g, '')
    .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/\*{3}/g, '')
    .replace(/\s+/g, ' ')
    .trim()
}

/** Краткое описание для поисковиков и превью ссылки: подзаголовок с городом или начало первого текста. */
function siteDescription(card: DocumentJson): string {
  const city = card.city && card.title && !card.title.includes(card.city) ? ` — ${card.city}` : ''
  if (card.title) return `${card.title}${city}`
  const text = card.sections.find((section) => section.type === 'text' && Boolean(section.content))
  if (text?.type !== 'text') return ''
  const plain = plainText(text.content)
  return plain.length > 160 ? `${plain.slice(0, 157).trimEnd()}…` : plain
}

function escapeHtml(value: string): string {
  return value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')
}

/** Теги для <head>: description, Open Graph и JSON-LD (если это сайт бизнеса). */
export function headTags(card: DocumentJson): string {
  const description = siteDescription(card)
  const meta = (attr: 'name' | 'property', key: string, value: string) =>
    `<meta ${attr}="${key}" content="${escapeHtml(value)}" />`

  const tags = [
    `<title>${escapeHtml(card.name)}${card.title ? ` — ${escapeHtml(card.title)}` : ''}</title>`,
    ...(description ? [meta('name', 'description', description)] : []),
    meta('property', 'og:type', 'website'),
    meta('property', 'og:locale', 'ru_RU'),
    meta('property', 'og:title', card.name),
    ...(description ? [meta('property', 'og:description', description)] : []),
    ...(isAbsoluteUrl(card.avatar) ? [meta('property', 'og:image', card.avatar!)] : []),
  ]

  const jsonLd = localBusiness(card)
  if (jsonLd) {
    // «<» внутри JSON экранируем: строка «</script>» в данных не должна закрыть тег
    tags.push(`<script type="application/ld+json">${JSON.stringify(jsonLd).replace(/</g, '\\u003c')}</script>`)
  }
  return tags.join('\n  ')
}
