import { useEffect, useEffectEvent, useMemo, useRef, useState } from 'react'
import type { User } from '@supabase/supabase-js'
import { saveAs } from 'file-saver'
import { exportHtml } from './lib/exportHtml'
import { parseDsl, serializeHeader } from './document/dsl'
import { validateDocument } from './document/validate'
import { parseAccent } from './document/domain/color'
import { resolveTheme } from './lib/themeEngine'
import { isThemePreference, persistTheme, resolveInitialTheme, type ThemePreference } from './lib/themePreference'
import { EditorPane, type DslFragment } from './components/EditorPane'
import { PreviewPane } from './components/PreviewPane'
import { Toolbar } from './components/Toolbar'
import { SitesList } from './components/SitesList'
import { PlaygroundPage } from './components/PlaygroundPage'
import { isPlaygroundPath, PLAYGROUND_PATH, playgroundAllowed } from './lib/playground'
import { useAuth } from './contexts/AuthContext'
import { AuthPage } from './components/auth/AuthPage'
import { useSites, type Site } from './hooks/useSites'
import { publishSite } from './lib/tatnetFunctions'
import { takeStartIntent, type StartIntent } from './lib/startIntent'
type MobileTab = 'editor' | 'preview'

export default function App() {
  const { user, loading, signOut } = useAuth()
  if (loading) return <Loading />
  return user ? <SignedInApp key={user.id} user={user} signOut={signOut} /> : <AuthPage />
}

function Loading() {
  return (
    <div className="ui-page flex items-center justify-center">
      <div className="text-ink-muted">Загрузка…</div>
    </div>
  )
}

function SignedInApp({ user, signOut }: { user: User; signOut: () => Promise<void> }) {
  const { sites, createSite, saveSite, deleteSite, updatePublishedUrl } = useSites(user.id)
  const [url, setUrl] = useState(() => new URL(window.location.href))
  const [description, setDescription] = useState('')
  const [showRecovery, setShowRecovery] = useState(false)
  const dirtyEditor = useRef(false)
  const siteId = url.searchParams.get('site')
  const site = sites?.find((item) => item.id === siteId)
  const create = url.searchParams.get('create')
  const panel = create === 'ai' || create === 'template' ? create : null

  const onPopState = useEffectEvent(() => {
    const next = new URL(window.location.href)
    if (next.href === url.href) return
    if (dirtyEditor.current && !window.confirm('Есть несохранённые изменения. Выйти без сохранения?')) {
      window.history.pushState(null, '', url)
      return
    }
    setUrl(next)
    setShowRecovery(false)
    setDescription('')
  })

  useEffect(() => {
    const current = new URL(window.location.href)
    const intent = takeStartIntent()
    if (intent && current.pathname === '/' && !current.search) {
      current.searchParams.set('create', intent)
      window.history.replaceState(null, '', current)
      setUrl(current)
    }
    const handlePopState = () => onPopState()
    window.addEventListener('popstate', handlePopState)
    return () => window.removeEventListener('popstate', handlePopState)
  }, [])

  const canPlayground = playgroundAllowed(user.id, {
    dev: import.meta.env.DEV,
    ids: import.meta.env.VITE_PLAYGROUND_USER_IDS,
  })

  function navigate(path: string, recovered = false) {
    setShowRecovery(recovered)
    window.history.pushState(null, '', path)
    setUrl(new URL(window.location.href))
    setDescription('')
  }

  function openSite(selected: Site, recovered = false) {
    navigate(`/?site=${encodeURIComponent(selected.id)}`, recovered)
  }

  function openPanel(next: StartIntent | null, initialDescription = '') {
    navigate(next ? `/?create=${next}` : '/')
    setDescription(initialDescription)
  }

  if (!sites && (siteId || isPlaygroundPath(url.pathname))) return <Loading />

  if (canPlayground && isPlaygroundPath(url.pathname)) {
    return <PlaygroundPage createSite={createSite} onSiteCreated={openSite} onBack={() => navigate('/')} />
  }

  // URL выбирает только среди сайтов, полученных с фильтром владельца и RLS.
  if (site) {
    return (
      <SiteEditor
        key={site.id}
        site={site}
        showRecovery={showRecovery}
        onDismissRecovery={() => setShowRecovery(false)}
        dirtyEditor={dirtyEditor}
        saveSite={saveSite}
        updatePublishedUrl={updatePublishedUrl}
        onSignOut={signOut}
        onBack={() => navigate('/')}
      />
    )
  }

  return (
    <SitesList
      sites={sites}
      userEmail={user.email}
      createSite={createSite}
      deleteSite={deleteSite}
      panel={panel}
      initialDescription={description}
      onPanelChange={openPanel}
      onEditSite={openSite}
      onSignOut={signOut}
      onOpenPlayground={canPlayground ? () => navigate(PLAYGROUND_PATH) : undefined}
    />
  )
}

interface SiteEditorProps {
  showRecovery: boolean
  onDismissRecovery: () => void
  site: Site
  dirtyEditor: { current: boolean }
  saveSite: (id: string, source: string, theme: ThemePreference) => Promise<{ error: { message: string } | null }>
  updatePublishedUrl: (id: string, url: string) => void
  onSignOut: () => Promise<void>
  onBack: () => void
}

function readDraft(source: string, previous?: Partial<ReturnType<typeof parseDsl>>, fragment?: DslFragment): {
  source: string
  document?: ReturnType<typeof parseDsl>['document']
  parts: string[]
  error: string | null
  fragment?: DslFragment
} {
  try {
    const parsed = parseDsl(source)
    const problem = validateDocument(parsed.document).find(({ severity }) => severity === 'error')
    if (problem) throw new Error(problem.section === undefined ? problem.message : `Раздел ${problem.section + 1}: ${problem.message}`)
    const parts = previous?.parts
    if (fragment && parts && (parsed.parts.length !== parts.length ||
      parsed.parts.some((part, index) => index !== fragment.index && part !== parts[index]))) {
      throw new Error(fragment.index === 0 ? 'Здесь можно изменить только шапку.' : 'Здесь можно изменить только один раздел.')
    }
    return { source, ...parsed, error: null, fragment }
  } catch (error) {
    return { source, document: previous?.document, parts: previous?.parts ?? [], error: (error as Error).message, fragment }
  }
}

function SiteEditor({ site, showRecovery, onDismissRecovery, dirtyEditor, saveSite, updatePublishedUrl, onSignOut, onBack }: SiteEditorProps) {
  const [savedSource, setSavedSource] = useState(site.dsl ?? '')
  const [draft, setDraft] = useState(() => readDraft(savedSource))
  const { document, parts, error: parseError } = draft

  const [themeOverride, setThemeOverride] = useState(() => resolveInitialTheme(site.id, site.theme))
  const [mobileTab, setMobileTab] = useState<MobileTab>('editor')
  const [saving, setSaving] = useState(false)
  const [saveError, setSaveError] = useState<string | null>(null)
  const [publishing, setPublishing] = useState(false)
  const [formDirty, setFormDirty] = useState(false)
  const [publishNotice, setPublishNotice] = useState<{ message: string; error?: boolean } | null>(null)
  function changeSource(source: string, fragment?: DslFragment) {
    setDraft((previous) => readDraft(source, previous, fragment))
  }

  function changeHeader(field: 'accent' | 'avatar', value: string) {
    if (document && !parseError && !formDirty) changeSource([serializeHeader({ ...document, [field]: value }), ...parts.slice(1)].join('\n\n') + '\n')
  }

  const resolved = useMemo(
    () => resolveTheme(document, themeOverride === 'auto' ? undefined : themeOverride),
    [document, themeOverride],
  )
  const dirty = formDirty || draft.source !== savedSource || themeOverride !== (isThemePreference(site.theme) ? site.theme : 'auto')
  const canSave = dirty && !formDirty && !saving && !publishing && !parseError && Boolean(document)

  async function handleSave() {
    if (!canSave || !document) return
    setSaving(true)
    setSaveError(null)
    try {
      const { error } = await saveSite(site.id, draft.source, themeOverride)
      if (error) setSaveError(`Не удалось сохранить: ${error.message}`)
      else setSavedSource(draft.source)
    } catch {
      setSaveError('Не удалось сохранить сайт. Попробуйте ещё раз')
    } finally {
      setSaving(false)
    }
  }

  const saveFromKeyboard = useEffectEvent(handleSave)
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 's') {
        event.preventDefault()
        void saveFromKeyboard()
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [])

  useEffect(() => {
    if (!dirty) return
    dirtyEditor.current = true
    const onBeforeUnload = (event: BeforeUnloadEvent) => event.preventDefault()
    window.addEventListener('beforeunload', onBeforeUnload)
    return () => {
      dirtyEditor.current = false
      window.removeEventListener('beforeunload', onBeforeUnload)
    }
  }, [dirty, dirtyEditor])

  const exportBlock = parseError ? 'Исправьте ошибки DSL перед экспортом.'
    : formDirty ? 'Примените или отмените правки в форме перед экспортом.'
      : !document ? 'Нет документа для экспорта.' : null

  function handleExportHtml() {
    if (exportBlock || !document) return
    const { html, filename } = exportHtml(document, resolved)
    saveAs(new Blob([html], { type: 'text/html;charset=utf-8' }), filename)
  }

  function confirmLeave() {
    return !dirty || window.confirm('Есть несохранённые изменения. Выйти без сохранения?')
  }

  async function handlePublish() {
    if (dirty || publishing || saving || parseError) return
    if (!document) {
      setPublishNotice({ message: 'Не удалось сгенерировать HTML для публикации.', error: true })
      return
    }
    if (!confirm(`Опубликовать сайт «${site.name}»?`)) return

    setPublishNotice(null)
    setPublishing(true)
    try {
      const { html } = exportHtml(document, resolved)
      const { url, error } = await publishSite(html, site.id)
      if (!url) {
        setPublishNotice({ message: `Ошибка публикации: ${error?.message ?? 'Ссылка недоступна'}`, error: true })
        return
      }

      updatePublishedUrl(site.id, url)
      let message = 'Сайт опубликован.'
      try {
        await navigator.clipboard.writeText(url)
        message += ' Ссылка скопирована.'
      } catch {
        // Ссылка уже доступна в панели редактора.
      }
      setPublishNotice({ message })
    } catch (error) {
      setPublishNotice({ message: error instanceof Error ? error.message : 'Не удалось опубликовать сайт', error: true })
    } finally {
      setPublishing(false)
    }
  }

  return (
    <div className="editor-ui h-dvh flex flex-col bg-zinc-100 dark:bg-zinc-950 text-zinc-900 dark:text-zinc-100">
      <Toolbar
        theme={resolved.theme}
        themeOverride={themeOverride}
        accent={parseAccent(document?.accent)}
        accentPreview={resolved.colors.accent}
        canEditAccent={Boolean(document) && !parseError && !formDirty}
        onAccentChange={(color) => {
          if (color !== parseAccent(document?.accent)) changeHeader('accent', color)
        }}
        onThemeChange={(theme) => {
          setThemeOverride(theme)
          persistTheme(site.id, theme)
        }}
        onExportHtml={handleExportHtml}
        exportBlock={exportBlock}
        parseError={parseError}
        onSignOut={() => { if (confirmLeave()) void onSignOut() }}
        onBackToList={() => { if (!saving && confirmLeave()) onBack() }}
        saving={saving}
        dirty={dirty}
        canSave={canSave}
        saveError={saveError}
        onSave={handleSave}
        siteName={site.name}
        onPublish={handlePublish}
        publishUrl={site.public_url}
        publishing={publishing}
        publishNotice={publishNotice}
      />
      {showRecovery && <aside aria-label="Восстановление сайта" className="shrink-0 max-h-[30vh] overflow-auto border-b border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-900 dark:border-amber-900 dark:bg-amber-950 dark:text-amber-100">
        <div className="flex items-start justify-between gap-3">
          <p role="status">Сайт восстановлен частично. Проверьте содержимое перед публикацией</p>
          <button type="button" className="shrink-0 rounded px-2 underline" onClick={onDismissRecovery}>Закрыть</button>
        </div>
      </aside>}
      <div className="editor-mobile-tabs border-b border-zinc-200 dark:border-zinc-800 shrink-0">
        {(['editor', 'preview'] as MobileTab[]).map((tab) => (
          <button
            key={tab}
            type="button"
            aria-pressed={mobileTab === tab}
            onClick={() => setMobileTab(tab)}
            className={`flex-1 border-b-2 py-2.5 text-sm font-medium ${
              mobileTab === tab
                ? 'border-indigo-600 text-indigo-600 dark:border-indigo-400 dark:text-indigo-400'
                : 'border-transparent text-zinc-600 hover:bg-zinc-200 dark:text-zinc-400 dark:hover:bg-zinc-900'
            }`}
          >
            {tab === 'editor' ? 'Редактор' : 'Превью'}
          </button>
        ))}
      </div>
      <div className="editor-panes flex-1 grid min-h-0 overflow-hidden">
        <div className="h-full min-h-0" data-active={mobileTab === 'editor'}>
          <EditorPane {...draft} onChange={changeSource} formDirty={formDirty} onFormDirty={setFormDirty} />
        </div>
        <div className="h-full min-h-0 border-t md:border-t-0 md:border-l border-zinc-200 dark:border-zinc-800" data-active={mobileTab === 'preview'}>
          <PreviewPane
            data={document ?? { name: 'Без имени', sections: [] }}
            resolved={resolved}
            onImageUpload={document && !parseError && !formDirty ? (dataUrl) => changeHeader('avatar', dataUrl) : undefined}
          />
        </div>
      </div>
    </div>
  )
}
