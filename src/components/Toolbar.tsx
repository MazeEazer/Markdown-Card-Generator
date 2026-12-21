import { useState } from 'react'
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

const button = 'inline-flex min-h-9 shrink-0 items-center justify-center gap-1.5 whitespace-nowrap rounded-lg border px-2.5 text-sm disabled:cursor-not-allowed'
const secondary = button + ' border-zinc-200 hover:border-zinc-300 hover:bg-zinc-100 dark:border-zinc-700 dark:hover:border-zinc-600 dark:hover:bg-zinc-800 disabled:opacity-50'
const disabledAction = ' disabled:border-zinc-200 disabled:bg-zinc-100 disabled:text-zinc-500 dark:disabled:border-zinc-700 dark:disabled:bg-zinc-800 dark:disabled:text-zinc-400'
const panel = 'editor-popover rounded-xl border border-zinc-200 bg-white text-zinc-900 shadow-lg dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-100'

interface ToolbarProps {
  theme: ThemeName
  themeOverride: ThemeName | 'auto'
  accent: string
  accentPreview: string
  canEditAccent: boolean
  onAccentChange: (color: string) => void
  onThemeChange: (theme: ThemeName | 'auto') => void
  onExportHtml: () => void
  exportBlock: string | null
  parseError: string | null
  onSignOut: () => void
  onBackToList: () => void
  saving: boolean
  dirty: boolean
  canSave: boolean
  onSave: () => void
  saveError: string | null
  siteName: string
  onPublish: () => void
  publishUrl: string | null
  publishing: boolean
  publishNotice: { message: string; error?: boolean } | null
}

export function Toolbar({
  theme, themeOverride, accent, accentPreview, canEditAccent, onAccentChange, onThemeChange, onExportHtml,
  exportBlock, parseError, onSignOut, onBackToList, saving, dirty, canSave, onSave, saveError, siteName,
  onPublish, publishUrl, publishing, publishNotice,
}: ToolbarProps) {
  const themeName = THEME_LABELS[theme]
  const color = accent === 'auto' ? accentPreview : accent.toLowerCase().replace(/^#([0-9a-f])([0-9a-f])([0-9a-f])$/, '#$1$1$2$2$3$3')
  const [hexDraft, setHexDraft] = useState<{ color: string; value: string }>()
  const publishLabel = publishUrl ? 'Обновить' : 'Опубликовать'
  const errorStyle = 'wrap-anywhere rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-700 dark:border-red-800 dark:bg-red-950/40 dark:text-red-400'

  return (
    <header className="shrink-0 space-y-2 border-b border-zinc-200 bg-white px-2.5 py-2 dark:border-zinc-800 dark:bg-zinc-950 sm:px-4">
      <div className="editor-toolbar-row items-center gap-2">
        <div className="editor-toolbar-site flex min-w-0 items-center gap-2">
          <button type="button" onClick={onBackToList} className={secondary} title="Мои сайты">← Назад</button>
          <span title={siteName} className="min-w-0 truncate text-sm font-medium">{siteName}</span>
          <span role="status" className={'shrink-0 whitespace-nowrap text-xs transition-colors duration-150 motion-reduce:transition-none ' + (dirty || saving || publishing
            ? 'text-amber-700 dark:text-amber-400' : 'text-zinc-600 dark:text-zinc-400')}>
            {publishing ? 'Публикация…' : saving ? 'Сохранение…' : dirty ? 'Не сохранено' : 'Сохранено'}
          </span>
        </div>

        <button type="button" popoverTarget="editor-appearance"
          aria-label={`Оформление: ${themeName}, ${accentPreview.toUpperCase()}`} title="Оформление"
          className={secondary}>
          <span className="size-3 rounded-full border border-zinc-500/40 transition-colors"
            style={{ backgroundColor: accentPreview }} aria-hidden="true" />
          {themeName}
          <span className="editor-toolbar-wide text-xs text-zinc-600 tabular-nums dark:text-zinc-400">{accentPreview.toUpperCase()}</span>
          <span className="text-xs text-zinc-500" aria-hidden="true">⌄</span>
        </button>
        <div id="editor-appearance" popover="auto" className={panel + ' w-72 space-y-3 p-3'}>
          <label className="block text-sm font-medium">
            Тема
            <select value={themeOverride} aria-label="Тема" onChange={(event) => onThemeChange(event.target.value as ThemeName | 'auto')}
              className="mt-1 w-full rounded-md border border-zinc-200 bg-zinc-50 px-2 py-1.5 dark:border-zinc-700 dark:bg-zinc-950">
              <option value="auto">Авто</option>
              {Object.entries(THEME_LABELS).map(([key, label]) => <option key={key} value={key}>{label}</option>)}
            </select>
          </label>
          {theme === 'vercel' ? (
            <p className="text-sm text-zinc-600 dark:text-zinc-400">В теме Vercel цвет задан темой.</p>
          ) : (
            <fieldset disabled={!canEditAccent} className="min-w-0 space-y-2 disabled:opacity-60">
              <legend className="text-sm font-medium">Акцент</legend>
              <div className="flex flex-wrap items-center gap-2">
                {ACCENT_PRESETS.map(([label, preset]) => (
                  <button key={preset} type="button" title={label} aria-label={label}
                    aria-pressed={accent !== 'auto' && color === preset} onClick={() => onAccentChange(preset)}
                    className="size-6 rounded-full border border-zinc-500/40 outline-offset-2 hover:border-zinc-900 aria-pressed:outline aria-pressed:outline-2 dark:hover:border-white"
                    style={{ backgroundColor: preset }} />
                ))}
                <button type="button" className="rounded border border-transparent px-1.5 py-1 text-xs hover:bg-zinc-100 aria-pressed:border-zinc-400 dark:hover:bg-zinc-800"
                  aria-pressed={accent === 'auto'} onClick={() => onAccentChange('auto')}>Авто</button>
              </div>
              <form className="flex items-center gap-2" onSubmit={(event) => {
                event.preventDefault()
                const hex = new FormData(event.currentTarget).get('hex')
                if (typeof hex === 'string') {
                  onAccentChange(hex.toLowerCase())
                  setHexDraft(undefined)
                }
              }}>
                <input type="color" aria-label="Произвольный цвет акцента" value={color}
                  onInput={(event) => onAccentChange(event.currentTarget.value)}
                  className="size-8 shrink-0 cursor-pointer rounded border border-zinc-300 dark:border-zinc-700" />
                <input name="hex" aria-label="HEX акцента" value={hexDraft?.color === color ? hexDraft.value : color.toUpperCase()}
                  onChange={(event) => setHexDraft({ color, value: event.target.value })}
                  required pattern="#[0-9a-fA-F]{3}([0-9a-fA-F]{3})?" maxLength={7} spellCheck={false}
                  className="min-w-0 flex-1 rounded-md border border-zinc-200 bg-transparent px-2 py-1.5 font-mono text-sm dark:border-zinc-700" />
                <button type="submit" className={secondary}>Применить</button>
              </form>
            </fieldset>
          )}
        </div>

        <div className="editor-toolbar-actions col-span-2 flex min-w-0 flex-wrap items-center gap-2">
          <button type="button" onClick={onSave} disabled={!canSave} aria-busy={saving}
            title="Сохранить (Ctrl/Cmd + S)" className={button + ' border-indigo-600 bg-indigo-600 font-medium text-white hover:border-indigo-700 hover:bg-indigo-700' + disabledAction}>
            Сохранить
          </button>
          <button type="button" onClick={onPublish} aria-busy={publishing}
            disabled={publishing || saving || dirty || Boolean(parseError)}
            title={exportBlock ?? (dirty ? 'Сначала сохраните изменения' : 'Опубликовать сайт')}
            className={button + ' border-emerald-700 bg-emerald-700 font-medium text-white hover:border-emerald-800 hover:bg-emerald-800' + disabledAction}>
            {publishLabel}
          </button>
          {publishUrl && (
            <a href={publishUrl} target="_blank" rel="noopener noreferrer" aria-label="Открыть опубликованный сайт"
              title="Открыть опубликованный сайт" className={secondary}>
              ↗<span className="editor-toolbar-wide">Открыть сайт</span>
            </a>
          )}
          <button type="button" onClick={onExportHtml} disabled={Boolean(exportBlock)}
            title={exportBlock ?? 'Экспорт HTML'} aria-label="Экспорт HTML" className={secondary}>
            <span className="editor-toolbar-wide">Экспорт</span> HTML
          </button>
          <button type="button" popoverTarget="editor-account" aria-label="Аккаунт" title="Аккаунт"
            className={secondary + ' ml-auto min-w-9 px-1 text-base'}>⋯</button>
          <div id="editor-account" popover="auto" className={panel + ' min-w-32 p-1.5'}>
            <button type="button" onClick={onSignOut} className="block w-full rounded-md px-2 py-1.5 text-left text-sm hover:bg-zinc-100 dark:hover:bg-zinc-800">
              Выйти
            </button>
          </div>
        </div>
      </div>

      {parseError ? (
        <div role="alert" className="wrap-anywhere rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-xs whitespace-pre-wrap text-amber-800 dark:border-amber-800 dark:bg-amber-950/40 dark:text-amber-400">
          {parseError}
        </div>
      ) : exportBlock && <p className="text-xs text-zinc-600 dark:text-zinc-300">{exportBlock}</p>}
      {saveError && <p role="alert" className={'editor-feedback ' + errorStyle}>{saveError}</p>}
      {publishNotice && <p role={publishNotice.error ? 'alert' : 'status'}
        className={'editor-feedback ' + (publishNotice.error ? errorStyle : 'rounded-lg bg-emerald-50 px-3 py-2 text-xs text-emerald-800 dark:bg-emerald-950 dark:text-emerald-300')}>
        {publishNotice.message}
      </p>}
    </header>
  )
}
