import type { CSSProperties } from 'react'
import { SectionBody } from './SectionBlocks'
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

export function Sections({
  data, colors, className = '', style, headingClass,
  headingStyle = { color: colors.accentText }, headingPrefix = '', bodyClass,
  bodyStyle = { color: colors.textMuted },
}: SectionProps) {
  return data.sections.map((section, index) => {
    if (section.type === 'amenities' && !section.items.length) return null
    return (
      <section key={index} className={`animate-fade-in ${className}`.trimEnd()}
        style={{ ...style, animationDelay: `${(index + 1) * 100}ms` }}>
        {section.title && <h2 className={headingClass} style={headingStyle}>{headingPrefix}{section.title}</h2>}
        <div className={bodyClass} style={bodyStyle}>
          <SectionBody section={section} colors={colors} />
        </div>
      </section>
    )
  })
}
