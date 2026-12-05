import { useEffect, useState } from 'react'
import { storedDocumentSchema, type DocumentJson } from '../document/schema/document'
import { supabase } from '../lib/supabase'
import type { ThemePreference } from '../lib/themePreference'

const siteColumns = 'id, name, document, theme, is_public, slug, created_at, updated_at, public_url'

export interface Site {
  id: string
  name: string
  document: DocumentJson
  theme: string
  is_public: boolean
  slug: string | null
  created_at: string
  updated_at: string
  public_url: string | null
}

export type CreateSite = (document: DocumentJson) => Promise<{ data: Site | null; error: { message: string } | null }>

export function useSites(userId: string) {
  const [sites, setSites] = useState<Site[] | null>(null)

  useEffect(() => {
    const request = new AbortController()
    void supabase
      .from('sites')
      .select(siteColumns)
      .eq('user_id', userId)
      .order('updated_at', { ascending: false })
      .abortSignal(request.signal)
      .then(({ data, error }) => {
        if (!request.signal.aborted) setSites(error ? [] : data ?? [])
      })
    return () => request.abort()
  }, [userId])

  const createSite: CreateSite = async (document) => {
    const checked = storedDocumentSchema.safeParse(document)
    if (!checked.success || !checked.data.name.trim()) return { data: null, error: { message: 'Проверьте данные сайта.' } }
    const name = checked.data.name.trim()
    const value = { ...checked.data, name }
    const baseSlug = name.toLowerCase().replace(/\s+/g, '-').replace(/[^\w-]/g, '').slice(0, 40)
    const result = await supabase
      .from('sites')
      .insert({ user_id: userId, name, document: value, theme: 'auto', slug: `${baseSlug}-${crypto.randomUUID()}` })
      .select(siteColumns)
      .single<Site>()

    if (result.data) {
      const site = result.data
      setSites((previous) => [site, ...(previous ?? [])])
    }
    return result
  }

  async function saveSite(id: string, document: DocumentJson, theme: ThemePreference) {
    const checked = storedDocumentSchema.safeParse(document)
    if (!checked.success || !checked.data.name.trim()) return { error: { message: 'Проверьте данные сайта.' } }
    const name = checked.data.name.trim()
    const value = { ...checked.data, name }
    const { data, error } = await supabase
      .from('sites')
      .update({ name, document: value, theme, updated_at: new Date().toISOString() })
      .eq('id', id)
      .eq('user_id', userId)
      .select('name, document, theme, updated_at')
      .single<Pick<Site, 'name' | 'document' | 'theme' | 'updated_at'>>()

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
