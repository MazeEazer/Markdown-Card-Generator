import type { ThemeName } from '../document/schema/header'
import { THEME_LABELS } from '../lib/themeEngine'

const ACCENT_PRESETS = [
  ['Красный', '#dc2626'],
  ['Синий', '#2563eb'],
  ['Зелёный', '#16834b'],
  ['Фиолетовый', '#7c3aed'],
  ['Оранжевый', '#c4510c'],
  ['Розовый', '#db2777'],
]

interface ToolbarProps {
  themeOverride: ThemeName | 'auto'
  accent: string
  accentPreview: string
  monochrome: boolean
  onAccentChange: (color: string) => void
  onThemeChange: (theme: ThemeName | 'auto') => void
  onLoadTemplate: () => void
  onExportHtml: () => void
  onExportMarkdown: () => void
  exportBlock: string | null
  parseError: string | null
  onSignOut: () => void
  userEmail: string | null | undefined
  onBackToList: () => void
  saving: boolean
  dirty: boolean
  canSave: boolean
  onSave: () => void
  saveError: string | null
  siteName?: string
  onPublish?: () => void
  publishUrl?: string | null
  publishing?: boolean
}

export function Toolbar({
  themeOverride,
  accent,
  accentPreview,
  monochrome,
  onAccentChange,
  onThemeChange,
  onLoadTemplate,
  onExportHtml,
  onExportMarkdown,
  exportBlock,
  parseError,
  onSignOut,
  userEmail,
  onBackToList,
  saving,
  dirty,
  canSave,
  onSave,
  saveError,
  siteName,
  onPublish,
  publishUrl,
  publishing = false,
}: ToolbarProps) {
  return (
    <header className="flex flex-col gap-2 px-4 py-3 border-b border-zinc-200 dark:border-zinc-800 bg-white dark:bg-zinc-950 shrink-0">
      <div className="flex items-center justify-between gap-3 flex-wrap">
        <div className="flex items-center gap-3">
          <button
            onClick={onBackToList}
            className="text-sm px-3 py-1.5 rounded-lg border border-zinc-200 dark:border-zinc-700 hover:bg-zinc-100 dark:hover:bg-zinc-800 transition-colors"
            title="Мои сайты"
          >
            ← Назад
          </button>
          {siteName && (
            <span className="text-sm font-medium text-zinc-600 dark:text-zinc-400">
              {siteName}
            </span>
          )}
          {saving ? (
            <span className="text-xs text-zinc-500 animate-pulse">Сохранение...</span>
          ) : dirty ? (
            <span className="text-xs text-amber-600 dark:text-amber-400">● не сохранено</span>
          ) : (
            <span className="text-xs text-zinc-400 dark:text-zinc-600">сохранено</span>
          )}
        </div>

        <div className="flex w-full flex-wrap items-center gap-2">
          <div className="flex flex-wrap items-center gap-2">
            {/* Кнопка Сохранить */}
            <button
              type="button"
              onClick={onSave}
              disabled={!canSave}
              title="Сохранить (Ctrl/Cmd + S)"
              className="text-sm px-4 py-1.5 rounded-lg font-medium transition-colors bg-indigo-600 text-white hover:bg-indigo-700 disabled:bg-zinc-200 disabled:text-zinc-400 dark:disabled:bg-zinc-800 dark:disabled:text-zinc-500 disabled:cursor-not-allowed"
            >
              {saving ? 'Сохранение...' : 'Сохранить'}
            </button>

            {/* Кнопка Опубликовать сайт */}
            {onPublish && (
              <button
                type="button"
                onClick={onPublish}
                disabled={publishing || saving || dirty || Boolean(parseError)}
                title={exportBlock ?? (dirty ? 'Сначала сохраните изменения' : 'Опубликовать сайт')}
                className="text-sm px-4 py-1.5 rounded-lg font-medium transition-colors bg-emerald-600 text-white hover:bg-emerald-700 disabled:bg-zinc-200 disabled:text-zinc-400 dark:disabled:bg-zinc-800 dark:disabled:text-zinc-500 disabled:cursor-not-allowed"
              >
                {publishing ? 'Публикация...' : publishUrl ? 'Обновить' : 'Опубликовать'}
              </button>
            )}

            {/* Ссылка на опубликованный сайт */}
            {publishUrl && (
              <a
                href={publishUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="text-xs px-3 py-1.5 rounded-lg bg-emerald-50 dark:bg-emerald-950/40 text-emerald-700 dark:text-emerald-400 border border-emerald-200 dark:border-emerald-800 hover:bg-emerald-100 dark:hover:bg-emerald-900/40 transition-colors"
                title="Открыть опубликованный сайт"
              >
                ↗ Открыть сайт
              </a>
            )}
          </div>

          <div className="ml-auto flex min-w-0 flex-wrap items-center justify-end gap-2">
            {userEmail && (
              <span className="text-xs text-zinc-500 hidden sm:inline">{userEmail}</span>
            )}

            <select
              value={themeOverride}
              title="Выбранная вручную тема важнее темы сайта. Vercel — монохромная тема без пользовательского акцента."
              onChange={(e) => onThemeChange(e.target.value as ThemeName | 'auto')}
              className="text-sm px-3 py-1.5 rounded-lg border border-zinc-200 dark:border-zinc-700 bg-zinc-50 dark:bg-zinc-900 text-zinc-800 dark:text-zinc-200"
            >
              <option value="auto">Тема: авто</option>
              {(Object.entries(THEME_LABELS) as [ThemeName, string][]).map(([key, label]) => (
                <option key={key} value={key}>
                  {key === 'vercel' ? `${label} (монохром)` : label}
                </option>
              ))}
            </select>

            <div
              role="group"
              aria-label="Цветовой акцент"
              className="flex items-center gap-1.5"
            >
              {ACCENT_PRESETS.map(([label, color]) => (
                <button
                  key={color}
                  type="button"
                  title={label}
                  aria-label={label}
                  aria-pressed={accent === color}
                  onClick={() => onAccentChange(color)}
                  className="size-5 rounded-full border border-black/20 outline-offset-2 aria-pressed:outline aria-pressed:outline-2"
                  style={{ backgroundColor: color }}
                />
              ))}
              <input
                type="color"
                aria-label="Произвольный цвет акцента"
                title="Произвольный цвет акцента"
                value={accent === 'auto' ? accentPreview : accent.toLowerCase().replace(/^#([0-9a-f])([0-9a-f])([0-9a-f])$/, '#$1$1$2$2$3$3')}
                onInput={(event) => onAccentChange(event.currentTarget.value)}
                className="h-7 w-8 cursor-pointer rounded border border-zinc-300 dark:border-zinc-700"
              />
              {monochrome && <span className="text-xs text-zinc-500">Vercel · монохром</span>}
            </div>

            <button
              type="button"
              onClick={onLoadTemplate}
              className="text-sm px-3 py-1.5 rounded-lg border border-zinc-200 dark:border-zinc-700 hover:bg-zinc-100 dark:hover:bg-zinc-800 transition-colors"
            >
              Загрузить пример
            </button>

            <button
              type="button"
              onClick={onExportHtml}
              disabled={Boolean(exportBlock)}
              title={exportBlock ?? undefined}
              className="text-sm px-3 py-1.5 rounded-lg border border-zinc-200 dark:border-zinc-700 hover:bg-zinc-100 dark:hover:bg-zinc-800 transition-colors"
            >
              Экспорт HTML
            </button>

            <button
              type="button"
              onClick={onExportMarkdown}
              disabled={Boolean(exportBlock)}
              title={exportBlock ?? 'Скачать обычный Markdown без директив DSL'}
              className="text-sm px-3 py-1.5 rounded-lg border border-zinc-200 dark:border-zinc-700 hover:bg-zinc-100 dark:hover:bg-zinc-800 transition-colors"
            >
              Экспорт Markdown
            </button>

            <button
              type="button"
              onClick={onSignOut}
              className="text-sm px-3 py-1.5 rounded-lg border border-zinc-200 dark:border-zinc-700 hover:bg-red-50 dark:hover:bg-red-950/40 hover:text-red-600 dark:hover:text-red-400 transition-colors"
            >
              Выйти
            </button>
          </div>
        </div>
      </div>

      {exportBlock && <p className="text-xs text-zinc-600 dark:text-zinc-300">{exportBlock}</p>}
      {parseError && (
        <div role="alert" className="text-xs whitespace-pre-wrap px-3 py-2 rounded-lg bg-amber-50 dark:bg-amber-950/40 text-amber-700 dark:text-amber-400 border border-amber-200 dark:border-amber-800">
          {parseError}
        </div>
      )}

      {saveError && (
        <div className="text-xs px-3 py-2 rounded-lg bg-red-50 dark:bg-red-950/40 text-red-700 dark:text-red-400 border border-red-200 dark:border-red-800">
          {saveError}
        </div>
      )}
    </header>
  )
}
