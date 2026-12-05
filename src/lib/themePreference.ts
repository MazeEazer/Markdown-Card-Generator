import { THEME_NAMES } from '../document/schema/header'
import type { ThemeName } from '../document/schema/header'

/** Значение селектора темы в редакторе: конкретная тема либо автоматический выбор. */
export type ThemePreference = ThemeName | 'auto'

const SITE_THEME_PREFIX = 'md-card:theme:'
const LAST_THEME_KEY = 'md-card:theme:last'

const THEME_PREFERENCES: ThemePreference[] = ['auto', ...THEME_NAMES]

export function isThemePreference(value: unknown): value is ThemePreference {
  return typeof value === 'string' && (THEME_PREFERENCES as string[]).includes(value)
}

function readTheme(key: string): ThemePreference | null {
  try {
    const value = localStorage.getItem(key)
    return isThemePreference(value) ? value : null
  } catch {
    return null
  }
}

/** Запоминает выбранную тему для сайта и как «последнюю использованную». */
export function persistTheme(siteId: string | null | undefined, theme: ThemePreference): void {
  try {
    localStorage.setItem(LAST_THEME_KEY, theme)
    if (siteId) localStorage.setItem(SITE_THEME_PREFIX + siteId, theme)
  } catch {
    // нет доступа к localStorage — не критично, тема останется в состоянии приложения
  }
}

/**
 * Тема при открытии сайта:
 * 1. локальный выбор для этого сайта (в т.ч. ещё не сохранённый в БД),
 * 2. значение из базы,
 * 3. последняя использованная тема,
 * 4. 'auto'.
 */
export function resolveInitialTheme(
  siteId: string | null | undefined,
  savedTheme: string | null | undefined,
): ThemePreference {
  const siteTheme = siteId ? readTheme(SITE_THEME_PREFIX + siteId) : null
  return siteTheme ?? (isThemePreference(savedTheme) ? savedTheme : readTheme(LAST_THEME_KEY) ?? 'auto')
}
