import './render.css'
import type { ResolvedTheme } from '../lib/themeEngine'
import type { DocumentJson } from '../document/schema/document'
import { BUSINESSES } from '../document/schema/header'
import { THEME_FONTS } from './fonts'
import { GlassTheme } from './Glass'
import { MinimalTheme } from './Minimal'
import { NoirTheme } from './Noir'
import { VercelTheme } from './Vercel'
import { ContactBar } from './shared/ContactBar'

const themes = { glass: GlassTheme, minimal: MinimalTheme, noir: NoirTheme, vercel: VercelTheme }

const words = (value = '') => value.toLowerCase().match(/[\p{L}\p{N}]+/gu)?.join(' ') ?? ''

/**
 * Сайт целиком: тема и панель связи. Панель — снаружи темы: корни тем прокручиваемые (overflow: auto),
 * и закреплённая внутри них панель прилипала бы к концу страницы, а не к низу экрана.
 * Обёртка .md-site — контейнер для правила @container: панель видна, когда узок сам сайт, а не окно браузера.
 */
export function Site({ data, resolved }: { data: DocumentJson; resolved: ResolvedTheme }) {
  const Theme = themes[resolved.theme]
  const categories = data.business && data.business !== 'other' ? BUSINESSES[data.business].split(', ') : []
  const [category] = categories
  const showCategory = category && ![data.name, data.title].some((value) =>
    categories.some((label) => ` ${words(value)} `.includes(` ${words(label)} `)))
  const displayData = showCategory ? { ...data, title: [data.title, category].filter(Boolean).join(' · ') } : data
  return (
    <div className="md-site">
      <Theme data={displayData} colors={resolved.colors} />
      <ContactBar card={data} colors={resolved.colors} font={THEME_FONTS[resolved.theme]} />
    </div>
  )
}
