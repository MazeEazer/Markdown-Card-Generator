import { createClient } from 'jsr:@supabase/supabase-js@2'
import { askGigaChat, GIGACHAT_PARAMS } from '../_shared/gigachat.ts'
import { handleGenerate, DEFAULT_DAILY_LIMIT, type GenerateServices } from './handler.ts'

const url = Deno.env.get('SUPABASE_URL')!
const anonKey = Deno.env.get('SUPABASE_ANON_KEY')!

// Служебный ключ используется только для журнала и подсчёта лимита. Проверки доступа идут с JWT пользователя.
const admin = createClient(url, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!, {
  auth: { persistSession: false, autoRefreshToken: false },
})

const userClient = (authHeader: string) => createClient(url, anonKey, { global: { headers: { Authorization: authHeader } } })

const configuredLimit = Number(Deno.env.get('GENERATION_DAILY_LIMIT'))
const dailyLimit = Number.isInteger(configuredLimit) && configuredLimit >= 0 ? configuredLimit : DEFAULT_DAILY_LIMIT

const unlimitedUsers = new Set(
  (Deno.env.get('GENERATION_UNLIMITED_USERS') ?? '').split(/[\s,]+/).filter(Boolean),
)

const services: GenerateServices = {
  async getUserId(authHeader) {
    if (!/^Bearer\s+\S+$/i.test(authHeader)) return null
    const { data, error } = await userClient(authHeader).auth.getUser(authHeader.replace(/^Bearer\s+/i, ''))
    return error || !data.user ? null : data.user.id
  },

  async siteBelongsToUser(authHeader, siteId, userId) {
    const { data, error } = await userClient(authHeader)
      .from('sites')
      .select('id')
      .eq('id', siteId)
      .eq('user_id', userId)
      .maybeSingle()
    if (error) throw new Error(`Не удалось проверить сайт: ${error.message}`)
    return Boolean(data)
  },

  // Запуск считается, если хотя бы одно обращение дошло до модели (занято/429 лимит не расходует)
  async countRuns(userId, since) {
    const { data, error } = await admin
      .from('generation_logs')
      .select('run_id')
      .eq('user_id', userId)
      .eq('kind', 'generate')
      .eq('reached_model', true)
      .gte('created_at', since.toISOString())
    if (error) throw new Error(`Не удалось посчитать лимит: ${error.message}`)
    return new Set(data.map((row) => row.run_id)).size
  },

  async insertLogs(rows) {
    const { error } = await admin.from('generation_logs').insert(rows)
    if (error) throw new Error(error.message)
  },

  askGigaChat,
  params: GIGACHAT_PARAMS,
  dailyLimit,
  unlimitedUsers,
}

Deno.serve((request) => handleGenerate(request, services))
