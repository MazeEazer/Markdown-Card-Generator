import './render.css'
import type { ResolvedTheme } from '../lib/themeEngine'
import type { DocumentJson } from '../document/schema/document'
import { THEME_FONTS } from './fonts'
import { GlassTheme } from './Glass'
import { MinimalTheme } from './Minimal'
import { NoirTheme } from './Noir'
import { VercelTheme } from './Vercel'
import { ContactBar } from './shared/ContactBar'

const themes = { glass: GlassTheme, minimal: MinimalTheme, noir: NoirTheme, vercel: VercelTheme }

/**
 * Сайт целиком: тема и панель связи. Панель — снаружи темы: корни тем прокручиваемые (overflow: auto),
 * и закреплённая внутри них панель прилипала бы к концу страницы, а не к низу экрана.
 * Обёртка .md-site — контейнер для правила @container: панель видна, когда узок сам сайт, а не окно браузера.
 */
export function Site({ data, resolved }: { data: DocumentJson; resolved: ResolvedTheme }) {
  const Theme = themes[resolved.theme]
  return (
    <div className="md-site">
      <Theme data={data} colors={resolved.colors} />
      <ContactBar card={data} colors={resolved.colors} font={THEME_FONTS[resolved.theme]} />
    </div>
  )
}
