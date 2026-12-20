import type { CSSProperties } from 'react'
import ReactMarkdown, { type Components } from 'react-markdown'
import remarkGfm from 'remark-gfm'
import type { ThemeColors } from '../../lib/themeEngine'
import type { DocumentJson } from '../../document/schema/document'
import { Icon } from './Icons'

export interface ThemeProps {
  data: DocumentJson
  colors: ThemeColors
}

const markdownComponents: Components = {
  table: ({ node: _node, ...props }) => (
    <div className="md-markdown-table-scroll" role="region" aria-label="Таблица" tabIndex={0}>
      <table {...props} />
    </div>
  ),
}

export function SectionContent({
  content,
  className,
  accent,
}: {
  content: string
  className?: string
  accent?: string
}) {
  return (
    <div
      className={className ? `md-section-content ${className}` : 'md-section-content'}
      style={{ '--md-content-accent': accent } as CSSProperties}
    >
      <ReactMarkdown remarkPlugins={[remarkGfm]} components={markdownComponents}>{content}</ReactMarkdown>
    </div>
  )
}

export function SkillsTags({ content, colors }: { content: string; colors: ThemeColors }) {
  const skills = content
    .split(/[,;\n]/)
    .map((s) => s.trim())
    // маркер «куска» секции (**/***) не должен попадать в теги
    .filter((s) => Boolean(s) && !/^\*+$/.test(s))

  if (skills.length <= 1) {
    return <SectionContent content={content} accent={colors.accentText} />
  }

  return (
    <div className="flex flex-wrap gap-2">
      {skills.map((skill, i) => (
        <span
          key={i}
          className="px-3 py-1 rounded-full text-sm font-medium"
          style={{ backgroundColor: `${colors.accent}22`, color: colors.accentText }}
        >
          {skill}
        </span>
      ))}
    </div>
  )
}

export function LinksList({
  links,
  colors,
  className,
  variant = 'soft',
}: {
  links: DocumentJson['links']
  colors: ThemeColors
  className?: string
  /** soft — плашки в цвете акцента, outline — нейтральные с бордером */
  variant?: 'soft' | 'outline'
}) {
  if (!links?.length) return null

  const isOutline = variant === 'outline'
  const linkStyle = isOutline
    ? { backgroundColor: `${colors.text}0a`, border: `1px solid ${colors.textMuted}44`, color: colors.text }
    : { backgroundColor: `${colors.accent}18`, color: colors.accentText }

  return (
    <div className={`flex flex-wrap gap-3 ${className ?? ''}`}>
      {links.map((link, i) => (
        <a
          key={i}
          href={link.url}
          target="_blank"
          rel="noopener noreferrer"
          className="inline-flex items-center gap-2 px-4 py-2 rounded-lg hover:underline"
          style={linkStyle}
        >
          <Icon icon={link.icon} color={isOutline ? colors.text : colors.accentText} />
          <span className="text-sm font-medium">{link.label}</span>
        </a>
      ))}
    </div>
  )
}

export function Avatar({
  src,
  name,
  size = 96,
  shape = 'circle',
  textColor = '#ffffff',
}: {
  src?: string
  name: string
  size?: number
  shape?: 'circle' | 'square'
  /** Цвет инициалов — на светлом акценте (монохромные темы) нужен тёмный */
  textColor?: string
}) {
  const borderRadius = shape === 'square' ? Math.round(size * 0.18) : 9999

  if (src) {
    return (
      <img
        src={src}
        alt={name}
        crossOrigin="anonymous" // ← критично для экспорта PDF
        width={size}
        height={size}
        className="shrink-0 object-cover"
        style={{ width: size, height: size, borderRadius }}
      />
    )
  }

  const initials = name
    .split(/\s+/u)
    .map((word) => word.match(/[\p{L}\p{N}]/u)?.[0])
    .filter(Boolean)
    .slice(0, 2)
    .join('')
    .toUpperCase()

  return (
    <div
      className="flex shrink-0 items-center justify-center font-bold"
      style={{
        width: size,
        height: size,
        fontSize: size * 0.35,
        background: 'var(--accent)',
        color: textColor,
        borderRadius,
      }}
    >
      {initials}
    </div>
  )
}

export function isSkillsSection(title: string): boolean {
  return /навык|skill/i.test(title)
}

/**
 * Монохромная ли тема: акцент — оттенок серого.
 * Используется для декоративных элементов, которые в чёрно-белых темах (Vercel)
 * должны оставаться нейтральными.
 */
export function isMonochromeAccent(color: string): boolean {
  const hex = color.replace('#', '')
  if (hex.length < 6) return false
  const r = hex.slice(0, 2).toLowerCase()
  const g = hex.slice(2, 4).toLowerCase()
  const b = hex.slice(4, 6).toLowerCase()
  return r === g && g === b
}
