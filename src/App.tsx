import { useEffect, useEffectEvent, useMemo, useRef, useState } from 'react'
import type { User } from '@supabase/supabase-js'
import { saveAs } from 'file-saver'
import { DEFAULT_TEMPLATE } from './data/templates'
import { exportHtml } from './lib/exportHtml'
import { parseCardMarkdown } from './lib/parser'
import { parseMarkdown } from './dsl/parser'
import type { DocumentJson } from './dsl/schema/document'
import { serializeChecked } from './dsl/serialize'
import { parseAccent } from './dsl/domain/color'
import { resolveTheme } from './lib/themeEngine'
import { isThemePreference, persistTheme, resolveInitialTheme, type ThemePreference } from './lib/themePreference'
import { EditorPane } from './components/EditorPane'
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

  function navigate(path: string) {
    window.history.pushState(null, '', path)
    setUrl(new URL(window.location.href))
    setDescription('')
  }

  function openSite(selected: Site) {
    navigate(`/?site=${encodeURIComponent(selected.id)}`)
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
        dirtyEditor={dirtyEditor}
        saveSite={saveSite}
        updatePublishedUrl={updatePublishedUrl}
        userEmail={user.email}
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
  site: Site
  dirtyEditor: { current: boolean }
  saveSite: (id: string, markdown: string, theme: ThemePreference) => Promise<{ error: { message: string } | null }>
  updatePublishedUrl: (id: string, url: string) => void
  userEmail?: string
  onSignOut: () => Promise<void>
  onBack: () => void
}

function SiteEditor({ site, dirtyEditor, saveSite, updatePublishedUrl, userEmail, onSignOut, onBack }: SiteEditorProps) {
  const savedText = useMemo(() => site.markdown.replace(/\r\n?/g, '\n'), [site.markdown])
  const [markdown, setMarkdown] = useState(savedText)
  const [themeOverride, setThemeOverride] = useState(() => resolveInitialTheme(site.id, site.theme))
  const [mobileTab, setMobileTab] = useState<MobileTab>('editor')
  const [saving, setSaving] = useState(false)
  const [saveError, setSaveError] = useState<string | null>(null)
  const [publishing, setPublishing] = useState(false)
  const parsed = useMemo(() => parseCardMarkdown(markdown), [markdown])
  function changeDocument(document: DocumentJson) {
    try {
      setMarkdown(serializeChecked(document))
      return undefined
    } catch (error) {
      return error instanceof Error ? error.message : 'Не удалось сохранить разметку.'
    }
  }

  function changeHeader(field: 'accent' | 'avatar', value: string) {
    setMarkdown((current) => {
      try {
        return serializeChecked({ ...parseMarkdown(current), [field]: value })
      } catch {
        return current
      }
    })
  }
  const displayCard: DocumentJson = parsed.document ?? { name: 'Без имени', sections: [] }
  const resolved = useMemo(
    () => resolveTheme(displayCard, themeOverride === 'auto' ? undefined : themeOverride),
    [displayCard, themeOverride],
  )
  const dirty = markdown !== savedText || themeOverride !== (isThemePreference(site.theme) ? site.theme : 'auto')
  const canSave = dirty && !saving && Boolean(parsed.data)

  async function handleSave() {
    if (!canSave) return
    setSaving(true)
    setSaveError(null)
    try {
      const { error } = await saveSite(site.id, markdown, themeOverride)
      if (error) setSaveError(`Не удалось сохранить: ${error.message}`)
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

  function handleExportHtml() {
    if (!parsed.data) return
    const { html, filename } = exportHtml(parsed.document!, resolved)
    saveAs(new Blob([html], { type: 'text/html;charset=utf-8' }), filename)
  }

  function confirmLeave() {
    return !dirty || window.confirm('Есть несохранённые изменения. Выйти без сохранения?')
  }

  async function handlePublish() {
    if (dirty || publishing) return
    if (!parsed.data) {
      alert('Не удалось сгенерировать HTML для публикации.')
      return
    }
    if (!confirm(`Опубликовать сайт «${site.name}»?`)) return

    setPublishing(true)
    try {
      const { html } = exportHtml(parsed.document!, resolved)
      const { url, error } = await publishSite(html, site.id)
      if (!url) {
        alert(`Ошибка публикации: ${error?.message ?? 'Ссылка недоступна'}`)
        return
      }

      updatePublishedUrl(site.id, url)
      let message = `Сайт опубликован!\n\n${url}`
      try {
        await navigator.clipboard.writeText(url)
        message += '\n\nСсылка скопирована.'
      } catch {
        // Ссылка уже доступна в панели редактора.
      }
      alert(message)
    } catch (error) {
      alert(error instanceof Error ? error.message : 'Не удалось опубликовать сайт')
    } finally {
      setPublishing(false)
    }
  }

  return (
    <div className="h-screen flex flex-col bg-zinc-100 dark:bg-zinc-950 text-zinc-900 dark:text-zinc-100">
      <Toolbar
        themeOverride={themeOverride}
        accent={parseAccent(displayCard.accent)}
        accentPreview={resolved.colors.accent}
        monochrome={resolved.theme === 'vercel'}
        onAccentChange={(color) => {
          if (color !== parseAccent(displayCard.accent)) changeHeader('accent', color)
        }}
        onThemeChange={(theme) => {
          setThemeOverride(theme)
          persistTheme(site.id, theme)
        }}
        onLoadTemplate={() => {
          if (!dirty || window.confirm('Загрузить пример? Несохранённые изменения будут потеряны.')) {
            setMarkdown(DEFAULT_TEMPLATE)
          }
        }}
        onExportHtml={handleExportHtml}
        parseError={parsed.error}
        onSignOut={() => { if (confirmLeave()) void onSignOut() }}
        userEmail={userEmail}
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
      />
      <div className="md:hidden flex border-b border-zinc-200 dark:border-zinc-800 shrink-0">
        {(['editor', 'preview'] as MobileTab[]).map((tab) => (
          <button
            key={tab}
            type="button"
            onClick={() => setMobileTab(tab)}
            className={`flex-1 py-2.5 text-sm font-medium transition-colors ${
              mobileTab === tab
                ? 'text-indigo-600 border-b-2 border-indigo-600'
                : 'text-zinc-500'
            }`}
          >
            {tab === 'editor' ? 'Редактор' : 'Превью'}
          </button>
        ))}
      </div>
      <div className="flex-1 grid grid-cols-1 md:grid-cols-2 min-h-0 overflow-hidden">
        <div className={`h-full min-h-0 ${mobileTab === 'editor' ? 'block' : 'hidden'} md:block`}>
          <EditorPane value={markdown} parsed={parsed} onChange={changeDocument} />
        </div>
        <div className={`h-full min-h-0 border-t md:border-t-0 md:border-l border-zinc-200 dark:border-zinc-800 ${mobileTab === 'preview' ? 'block' : 'hidden'} md:block`}>
          <PreviewPane
            data={displayCard}
            resolved={resolved}
            onImageUpload={parsed.data ? (dataUrl) => changeHeader('avatar', dataUrl) : undefined}
          />
        </div>
      </div>
    </div>
  )
}
