import { useEffect, useState } from 'react'
import { parseDsl, serializeDsl } from '../document/dsl'
import { validateDocument } from '../document/validate'
import { storedDocumentSchema, type DocumentJson } from '../document/schema/document'
import { supabase } from '../lib/supabase'
import type { ThemePreference } from '../lib/themePreference'

const siteColumns = 'id, name, dsl, theme, is_public, slug, created_at, updated_at, public_url'

export interface Site {
  id: string
  name: string
  dsl: string | null
  theme: string
  is_public: boolean
  slug: string | null
  created_at: string
  updated_at: string
  public_url: string | null
}

export type CreateSite = (document: DocumentJson | string) => Promise<{ data: Site | null; error: { message: string } | null }>

type StoredSite = Site & { document: unknown; markdown: string | null }

async function openStoredSite({ document, markdown, ...site }: StoredSite): Promise<Site> {
  if (site.dsl !== null) return site
  const legacy = storedDocumentSchema.safeParse(document)
  if (legacy.success) return { ...site, dsl: serializeDsl(legacy.data) }
  if (markdown) {
    try {
      const { parseMarkdown } = await import('../../scripts/legacy/parser')
      return { ...site, dsl: serializeDsl(parseMarkdown(markdown)) }
    } catch {
      return { ...site, dsl: markdown }
    }
  }
  return site
}

function siteName(source: string) {
  try {
    const { document } = parseDsl(source)
    return validateDocument(document).some(({ severity }) => severity === 'error') ? '' : document.name.trim()
  } catch {
    return ''
  }
}

export function useSites(userId: string) {
  const [sites, setSites] = useState<Site[] | null>(null)

  useEffect(() => {
    const request = new AbortController()
    void supabase
      .from('sites')
      .select(siteColumns + ', document, markdown')
      .eq('user_id', userId)
      .order('updated_at', { ascending: false })
      .abortSignal(request.signal)
      .overrideTypes<StoredSite[], { merge: false }>()
      .then(async ({ data, error }) => {
        const loaded = error ? [] : await Promise.all((data ?? []).map(openStoredSite))
        if (!request.signal.aborted) setSites(loaded)
      })
    return () => request.abort()
  }, [userId])

  const createSite: CreateSite = async (document) => {
    const checked = typeof document === 'string' ? null : storedDocumentSchema.safeParse(document)
    const dsl = typeof document === 'string' ? document : checked?.success ? serializeDsl(checked.data) : ''
    const name = siteName(dsl)
    if (!name) return { data: null, error: { message: 'Проверьте данные сайта.' } }
    const baseSlug = name.toLowerCase().replace(/\s+/g, '-').replace(/[^\w-]/g, '').slice(0, 40)
    const result = await supabase
      .from('sites')
      .insert({ user_id: userId, name, dsl, theme: 'auto', slug: `${baseSlug}-${crypto.randomUUID()}` })
      .select(siteColumns)
      .single<Site>()

    if (result.data) {
      const site = result.data
      setSites((previous) => [site, ...(previous ?? [])])
    }
    return result
  }

  async function saveSite(id: string, dsl: string, theme: ThemePreference) {
    const name = siteName(dsl)
    if (!name) return { error: { message: 'Проверьте данные сайта.' } }
    const { data, error } = await supabase
      .from('sites')
      .update({ name, dsl, theme, updated_at: new Date().toISOString() })
      .eq('id', id)
      .eq('user_id', userId)
      .select('name, dsl, theme, updated_at')
      .single<Pick<Site, 'name' | 'dsl' | 'theme' | 'updated_at'>>()

    if (data) {
      setSites((previous) => {
        if (!previous) return null
        const updated = previous.map((site) => site.id === id ? { ...site, ...data } : site)
        return updated.sort((a, b) => Date.parse(b.updated_at) - Date.parse(a.updated_at))
      })
    }
    return { error }
  }

  async function deleteSite(id: string) {
    const { error } = await supabase
      .from('sites')
      .delete()
      .eq('id', id)
      .eq('user_id', userId)
      .select('id')
      .single()

    if (!error) setSites((previous) => previous?.filter((site) => site.id !== id) ?? null)
    return { error }
  }

  function updatePublishedUrl(id: string, url: string) {
    setSites((previous) => previous?.map((site) => site.id === id ? { ...site, public_url: url } : site) ?? null)
  }

  return { sites, createSite, saveSite, deleteSite, updatePublishedUrl }
}
