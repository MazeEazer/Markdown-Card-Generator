import type { CSSProperties } from 'react'
import { contactLinks } from '../../document/domain/contactLinks'
import { mapQuery } from '../../document/domain/mapLinks'
import { markdown } from '../../document/dsl'
import { ContactsBlock, SectionBody } from './SectionBlocks'
import type { ThemeProps } from './ThemeParts'

interface SectionProps extends ThemeProps {
  className?: string
  style?: CSSProperties
  headingClass: string
  headingStyle?: CSSProperties
  headingPrefix?: string
  bodyClass?: string
  bodyStyle?: CSSProperties
}

type LinkNode = { type: string; url?: string; children?: readonly LinkNode[] }

function collectLinks(node: LinkNode, urls: Set<string>) {
  if (node.type === 'link' && node.url) urls.add(node.url.trim())
  node.children?.forEach((child) => collectLinks(child, urls))
}

export function Sections({
  data, colors, className = '', style, headingClass,
  headingStyle = { color: colors.accentText }, headingPrefix = '', bodyClass,
  bodyStyle = { color: colors.textMuted },
}: SectionProps) {
  const urls = new Set(data.links?.map(({ url }) => url.trim()))
  const normalize = (value: string | null | undefined) => value?.trim().toLowerCase()
  const city = normalize(data.location) === normalize(data.city) ? undefined : data.city?.trim()
  const street = data.address?.trim()
  const cityInStreet = street?.split(',').some((part) => normalize(part) === normalize(city))
  const address = [cityInStreet ? undefined : city, street].filter(Boolean).join(', ')
  const maps = data.sections.map((section) => section.type === 'map' ? normalize(mapQuery(data, section.address)) : undefined)
  for (const section of data.sections) {
    if (section.type === 'text') collectLinks(markdown.parse(section.content), urls)
    if (section.type === 'accordion') for (const item of section.items) collectLinks(markdown.parse(item.content), urls)
    if (section.type === 'cards') for (const item of section.items) if (item.url) urls.add(item.url.trim())
  }
  const links = contactLinks(data).filter(({ href }) => {
    if (!href) return true
    if (urls.has(href)) return false
    urls.add(href)
    return true
  })
  const shownAddress = maps.includes(normalize(address)) || (!city && street && maps.includes(normalize(mapQuery(data))))
  const contactAddress = shownAddress || normalize(address) === normalize(data.location) ? undefined : address
  const contactIndex = data.sections.findIndex(({ type }) => type === 'contacts')
  const sections = contactIndex < 0 && (contactAddress || links.length)
    ? [...data.sections, { type: 'contacts' as const, title: 'Контакты' }] : data.sections
  return sections.map((section, index) => {
    if (section.type === 'contacts' && ((!contactAddress && !links.length) || (contactIndex >= 0 && contactIndex !== index))) return null
    if (section.type === 'map' && (!maps[index] || maps.indexOf(maps[index]) !== index)) return null
    return (
      <section key={index} className={`animate-fade-in ${className}`.trimEnd()}
        style={{ ...style, animationDelay: `${(index + 1) * 100}ms` }}>
        {section.title && <h2 className={headingClass} style={headingStyle}>{headingPrefix}{section.title}</h2>}
        <div className={bodyClass} style={bodyStyle}>
          {section.type === 'contacts' ? <ContactsBlock links={links} address={contactAddress} colors={colors} />
            : <SectionBody section={section} card={data} colors={colors} />}
        </div>
      </section>
    )
  })
}
