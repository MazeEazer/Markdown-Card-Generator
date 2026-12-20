import type { ThemeProps } from './shared/ThemeParts'
import { THEME_FONTS } from './fonts'
import { Avatar, LinksList } from './shared/ThemeParts'
import { Sections } from './shared/Sections'

/** Бордер в духе vercel.com — единственный цвет, которого нет в палитре темы. */
const BORDER = '#262626'
const MONO = "'Geist Mono', 'JetBrains Mono', ui-monospace, monospace"

export function VercelTheme({ data, colors }: ThemeProps) {
  return (
    <div
      className="min-h-full w-full overflow-auto relative"
      style={{
        background: '#000000',
        color: colors.text,
        fontFamily: THEME_FONTS.vercel,
        ['--accent' as string]: colors.accent,
      }}
    >
      {/* Свечение сверху — как в hero на vercel.com (белое, монохромное) */}
      <div
        className="absolute inset-0 pointer-events-none"
        style={{
          backgroundImage: `radial-gradient(120% 55% at 50% 0%, ${colors.accent}14 0%, transparent 65%)`,
        }}
      />

      <div className="relative max-w-2xl mx-auto px-6 py-16">
        <header className="mb-12 animate-fade-in">
          <div className="md-site-header-row flex items-center gap-5 mb-6">
            <div
              style={{
                padding: 4,
                borderRadius: 16,
                border: `1px solid ${BORDER}`,
                background: colors.surface,
              }}
            >
              <Avatar src={data.avatar} name={data.name} size={72} shape="square" textColor={colors.textOnAccent} />
            </div>
            <div>
              {data.location && (
                <p className="text-xs uppercase tracking-widest mb-2" style={{ fontFamily: MONO, color: colors.accentText }}>
                  ▲ {data.location}
                </p>
              )}
              <h1 className="text-4xl font-semibold tracking-tight">{data.name}</h1>
              {data.title && (
                <p className="text-base mt-2" style={{ color: colors.textMuted }}>
                  {data.title}
                </p>
              )}
            </div>
          </div>
          <LinksList links={data.links} colors={colors} variant="outline" />
        </header>

        <div className="space-y-4">
          <Sections data={data} colors={colors}
            style={{ background: colors.surface, border: `1px solid ${BORDER}`, borderRadius: 12, padding: '1.5rem' }}
            headingClass="text-xs uppercase tracking-widest mb-4" headingStyle={{ fontFamily: MONO, color: colors.accentText }}
            bodyClass="text-sm leading-relaxed" />
        </div>

        <footer
          className="mt-16 pt-6 text-xs text-center"
          style={{ fontFamily: MONO, borderTop: `1px solid ${BORDER}`, color: colors.textMuted }}
        >
          ▲ {data.name} · {new Date().getFullYear()}
        </footer>
      </div>
    </div>
  )
}