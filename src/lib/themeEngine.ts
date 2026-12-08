import type { ThemeName } from '../document/schema/header.ts'
import { compositeColor, contrast, parseAccent, readableAccent, textOn } from '../document/domain/color.ts'
import type { DocumentJson } from '../document/schema/document'

export interface ThemeColors {
  accent: string
  accentLight: string
  accentDark: string
  background: string
  surface: string
  text: string
  textMuted: string
  accentText: string
  textOnAccent: string
}

export interface ResolvedTheme {
  theme: ThemeName
  colors: ThemeColors
}

function hashString(str: string): number {
  let hash = 0
  for (let i = 0; i < str.length; i++) {
    hash = (hash << 5) - hash + str.charCodeAt(i)
    hash |= 0
  }
  return Math.abs(hash)
}

function hslToHex(h: number, s: number, l: number): string {
  s /= 100
  l /= 100
  const a = s * Math.min(l, 1 - l)
  const f = (n: number) => {
    const k = (n + h / 30) % 12
    const color = l - a * Math.max(Math.min(k - 3, 9 - k, 1), -1)
    return Math.round(255 * color)
      .toString(16)
      .padStart(2, '0')
  }
  return `#${f(0)}${f(8)}${f(4)}`
}

type Palette = Omit<ThemeColors, 'accentText' | 'textOnAccent'>

function generatePalette(seed: string): Palette {
  const hash = hashString(seed)
  const hue = hash % 360
  const accent = hslToHex(hue, 72, 55)
  const accentLight = hslToHex(hue, 65, 70)
  const accentDark = hslToHex(hue, 75, 38)

  return {
    accent,
    accentLight,
    accentDark,
    background: hslToHex(hue, 25, 97),
    surface: '#ffffff',
    text: hslToHex(hue, 15, 15),
    textMuted: hslToHex(hue, 10, 45),
  }
}

const THEME_KEYWORDS: Record<ThemeName, string[]> = {
  glass: ['design', 'designer', 'creative', 'art', 'ui', 'ux', 'illustrat', 'brand', 'дизайн', 'креатив', 'architect', 'data', 'scientist', 'research', 'аналит', 'архитект'],
  noir: ['developer', 'engineer', 'program', 'code', 'dev', 'backend', 'frontend', 'fullstack', 'разработ', 'инженер'],
  minimal: ['manager', 'director', 'lead', 'consult', 'analyst', 'product', 'менедж', 'директор', 'консульт'],
  vercel: ['vercel', 'next.js', 'nextjs', 'geist', 'monochrome', 'монохром', 'serverless'],
}

function detectTheme(data: DocumentJson): ThemeName {
  const corpus = [
    data.title,
    ...data.sections.map((s) => `${s.title} ${s.type === 'text' ? s.content : ''}`),
  ]
    .join(' ')
    .toLowerCase()

  let best: ThemeName = 'glass'
  let bestScore = 0

  for (const [theme, keywords] of Object.entries(THEME_KEYWORDS) as [ThemeName, string[]][]) {
    const score = keywords.reduce((acc, kw) => acc + (corpus.includes(kw) ? 1 : 0), 0)
    if (score > bestScore) {
      bestScore = score
      best = theme
    }
  }

  return bestScore > 0 ? best : 'glass'
}

/** Темы, которые всегда остаются чёрно-белыми: пользовательский accent к ним не применяется. */
const MONOCHROME_THEMES: ThemeName[] = ['vercel']

function paletteForTheme(theme: ThemeName, seed: string): Palette {
  const base = generatePalette(seed)

  switch (theme) {
    case 'noir':
      return {
        ...base,
        background: '#0a0a0f',
        surface: '#14141f',
        text: '#f0f0f5',
        textMuted: '#8888a0',
      }
    case 'minimal':
      return {
        ...base,
        background: '#fafafa',
        surface: '#ffffff',
        text: '#1a1a1a',
        textMuted: '#666666',
      }
    case 'glass':
      return {
        ...base,
        background: '#ffffff',
        surface: 'rgba(255,255,255,0.15)',
        text: '#1a1a2e',
        textMuted: '#555570',
      }
    case 'vercel':
      // Монохромная тема: акцент всегда белый, цвета из имени/accent: не используются
      return {
        ...base,
        accent: '#ffffff',
        accentLight: '#d4d4d4',
        accentDark: '#8f8f8f',
        background: '#000000',
        surface: '#0a0a0a',
        text: '#ededed',
        textMuted: '#8f8f8f',
      }
    default:
      return base
  }
}

export function resolveTheme(data: DocumentJson | null | undefined, overrideTheme?: ThemeName): ResolvedTheme {
  const safe = data ?? { name: 'Guest', title: '', theme: 'auto' as const, accent: 'auto' as const, links: [], sections: [] }

  const theme = overrideTheme ?? (safe.theme && safe.theme !== 'auto' ? safe.theme : detectTheme(safe))

  const seed = safe.name
  // Монохромные темы (Vercel) не принимают пользовательский accent — иначе пропадает их чёрно-белый стиль
  const accent = parseAccent(safe.accent)
  const useCustomAccent = accent !== 'auto' && !MONOCHROME_THEMES.includes(theme)
  const colors = useCustomAccent
    ? { ...paletteForTheme(theme, seed), accent, accentLight: accent, accentDark: accent }
    : paletteForTheme(theme, seed)

  // Граница яркости реальных фонов (градиент темы и полупрозрачные плашки).
  // Glass смешивает градиент с белым, а Noir — два акцентных слоя поверх тёмной основы.
  const background = theme === 'glass' ? compositeColor(colors.background, `${colors.accentLight}44`)
    : theme === 'noir' ? compositeColor(colors.background, `${colors.accent}15`, `${colors.accentDark}20`)
      : colors.background
  const tinted = [background, compositeColor(colors.background, colors.surface)].map((base) =>
    compositeColor(base, `${colors.accent}0f`, `${colors.accent}22`, `${colors.text}1a`))
  const darkestOrLightest = [background, ...tinted].reduce((worst, surface) =>
    contrast(colors.text, surface) < contrast(colors.text, worst) ? surface : worst)
  return {
    theme,
    colors: {
      ...colors,
      accentText: readableAccent(colors.accent, darkestOrLightest, 4.7),
      textMuted: readableAccent(colors.textMuted, darkestOrLightest, 4.7),
      textOnAccent: textOn(colors.accent),
    },
  }
}

export const THEME_LABELS: Record<ThemeName, string> = {
  glass: 'Glass',
  minimal: 'Minimal',
  noir: 'Noir',
  vercel: 'Vercel',
}
