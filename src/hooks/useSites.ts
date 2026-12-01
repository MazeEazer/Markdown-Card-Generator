import { useState, useEffect } from 'react'
import { supabase } from '../lib/supabase'
import { useAuth } from '../contexts/AuthContext'
import type { ThemePreference } from '../lib/themePreference'

export interface Site {
  id: string
  name: string
  markdown: string
  theme: string
  is_public: boolean
  slug: string | null
  created_at: string
  updated_at: string
  public_url: string | null
}

export function useSites() {
  const { user } = useAuth()
  const [sites, setSites] = useState<Site[]>([])
  const [loading, setLoading] = useState(true)
  const [currentSiteId, setCurrentSiteId] = useState<string | null>(null)

  const userId = user?.id
  useEffect(() => {
    if (!userId) return
    let active = true
    setLoading(true)

    void supabase
      .from('sites')
      .select('*')
      .eq('user_id', userId)
      .order('updated_at', { ascending: false })
      .then(({ data, error }) => {
        if (!active) return
        setSites(error ? [] : data ?? [])
        setLoading(false)
      })

    return () => { active = false }
  }, [userId])

  // Создание нового сайта
  async function createSite(
    name: string,
    markdown: string,
    theme: ThemePreference = 'auto',
  ): Promise<{ data: Site | null; error: any }> {
    // Добавляем timestamp, чтобы slug ВСЕГДА был уникальным
    const baseSlug = name.toLowerCase().replace(/\s+/g, '-').replace(/[^\w-]/g, '').slice(0, 40)
    const uniqueSlug = `${baseSlug}-${Date.now()}`
    
    const { data, error } = await supabase
      .from('sites')
      .insert({
        user_id: user!.id,
        name,
        markdown,
        theme,
        slug: uniqueSlug // <-- Вот это гарантирует отсутствие ошибки 409
      })
      .select()
      .single()

    if (!error && data) {
      setSites(prev => [data, ...prev])
      setCurrentSiteId(data.id)
    }
    
    return { data, error }
  }
  // Сохранение существующего сайта
async function saveSite(
  id: string,
  markdown: string,
  theme?: ThemePreference,
): Promise<{ error: any }> {
  const updatedAt = new Date().toISOString()
  const { error } = await supabase
    .from('sites')
    .update({
      markdown,
      ...(theme ? { theme } : {}),
      updated_at: updatedAt,
    })
    .eq('id', id)
    .eq('user_id', user!.id)

  if (!error) {
    setSites(prev => prev.map(s =>
      s.id === id ? { ...s, markdown, ...(theme ? { theme } : {}), updated_at: updatedAt } : s
    ))
  }

  return { error }
}

  // Удаление сайта
  async function deleteSite(id: string): Promise<{ error: any }> {
    const { error } = await supabase
      .from('sites')
      .delete()
      .eq('id', id)
      .eq('user_id', user!.id)

    if (!error) {
      setSites(prev => prev.filter(s => s.id !== id))
      if (currentSiteId === id) {
        setCurrentSiteId(null)
      }
    }
    
    return { error }
  }
  return {
    sites,
    loading,
    currentSiteId,
    setCurrentSiteId,
    createSite,
    saveSite,
    deleteSite,
  }
}
