import { buildSystemPrompt } from '../src/document/generation/prompt.ts'
import { generateSite, DEFAULT_MODEL, GENERATION_PARAMS, ModelNotReachedError, type ChatModel } from '../src/document/generation/generate.ts'
import { serializeDsl } from '../src/document/dsl.ts'
import { askGigaChat } from '../supabase/functions/_shared/gigachat.ts'

const limit = 56
const output = 'experiments/generation-comparison-2026-12-14.json'
const archive = JSON.parse(Deno.readTextFileSync('experiments/final-cases-2026-12-14.json')) as { id: string; description: string }[]
const known = ['release-01', 'release-05', 'release-08', 'new-language', 'new-brows', 'control-private', 'release-10']
const cases = [
  ...known.map((id) => ({ ...archive.find((item) => item.id === id)!, group: 'known' })),
  { id: 'frames', group: 'new', description: 'В Калуге держу мастерскую «Рамка рядом», оформляю вышивки и фотографии в багет. Рамка для фото 20×30 — от 900 рублей без стекла, стекло для этой рамки — 350 рублей. Готовые работы выдаю по средам и пятницам с 16 до 19. На дом не выезжаю. Вопросы на frames@example.org.' },
  { id: 'cycles', group: 'new', description: 'Веломастерская «Третий круг» в Томске. Настройка тормозов — 850 рублей за велосипед, сборка велосипеда из коробки — 2400 рублей. Принимаю по звонку +7 900 000-14-23, WhatsApp на этом номере нет. Адрес приёма только клиентам после записи. Отзывов пока нет.' },
  { id: 'dog', group: 'new', description: 'Груминг «Репей» в Воронеже. Гигиеническая стрижка мелких собак — 1600 рублей, вычёсывание — от 1000 рублей. Кошек не принимаю. В воскресенье только выдаю уже записанных собак с 12 до 14, новых записей в этот день нет. Запись через Telegram @repey_demo.' },
  { id: 'bread', group: 'new', description: 'Пекарня «Второй замес» в Твери печёт на заказ: пшеничный хлеб 600 г за 280 рублей и фокачча 400 г за 320 рублей. Забрать можно в субботу с 10 до 13 после подтверждения заказа. Доставки нет. Заказы на zames@example.org. Домашний адрес для моих записей: вымышленная ул. Макетная, 90, его на сайте не указывать.' },
  { id: 'ceramics', group: 'new', description: 'В Ижевске веду «Глину в субботу», мастерскую ручной лепки для взрослых. Занятие 2100 рублей за 90 минут, глина включена, обжиг оплачивается отдельно. Работаем по субботам с 11 до 16, только по записи. Почта clay@example.org, телефон +7 900 000-26-31 для звонков.' },
]
const A = buildSystemPrompt()
const B = A.replace(/1\. Бери факты[^\n]+/, '1. Перед выдачей сверь каждое утверждение с описанием. Для каждой названной услуги сохрани ставку, единицу, длительность и условия применимости вместе. Сохрани явно названную специализацию, отрицания и исключения, даже если они не поместились в специализированный блок. Если данных нет, поле пропусти. Просмотри шапку, текст, ссылки и карту: в них должны остаться только публичные сведения. Адрес, телефон или другой факт для внутреннего использования исключи везде.')
  .replace('Номер для звонков пиши в phone, номер только для WhatsApp — в contacts.whatsapp.', 'Телефон для звонков — поле phone прямо в header наравне с name. Внутри contacts поля phone нет. WhatsApp заполняй только при явном указании WhatsApp.')
  .replace('Перед ответом сверь полноту, достоверность и связи фактов с описанием, соответствие блоков содержанию и перечислений схеме.', 'Перед ответом проверь соответствие блоков содержанию и перечислений схеме.')
const checker = B + '\nПроверь переданный сайт по исходному описанию. Сохрани верные факты и формат. Исправь только неподтверждённое, искажённое, запрещённое или пропущенное. Верни целый Markdown DSL, даже если правки не нужны.'
const state = {
  sourceCommit: 'a2b2c62eefbaa7c27ff8383cc233c36858a33030',
  model: DEFAULT_MODEL, params: GENERATION_PARAMS, limit, cases, prompts: { A, B, checker },
  requests: [] as { type: 'oauth' | 'completion'; caseId: string; arm: string; status?: number }[],
  runs: [] as { id: string; arm: string; durationMs: number; dsl: string | null; result: Awaited<ReturnType<typeof generateSite>> }[],
}
if (Deno.args.includes('--replay')) {
  const saved = JSON.parse(Deno.readTextFileSync(output)) as typeof state
  for (const run of saved.runs) {
    const item = saved.cases.find(({ id }) => id === run.id)!
    let index = 0
    const result = await generateSite({
      description: item.description, model: DEFAULT_MODEL,
      deadlineMs: 180_000, requestTimeoutMs: 120_000, minAttemptMs: 20_000,
      systemPrompt: run.arm === 'A' ? saved.prompts.A : saved.prompts.B,
      askGigaChat: async (_model, _system, request) => {
        const attempt = run.result.attempts[index++]
        if (attempt?.request !== request) throw new Error(`Изменился запрос ${run.arm}/${run.id}`)
        if (!attempt.reply) throw new ModelNotReachedError(attempt.error ?? 'Ответ отсутствует', 'unavailable')
        return attempt.reply
      },
    })
    if (result.outcome !== run.result.outcome || index !== run.result.attempts.length ||
        (result.document ? serializeDsl(result.document) : null) !== run.dsl) {
      throw new Error(`Изменился результат ${run.arm}/${run.id}`)
    }
  }
  console.log(`Воспроизведено без сети: ${saved.runs.length}`)
  Deno.exit(0)
}

const write = () => Deno.writeTextFileSync(output, JSON.stringify(state, null, 2) + '\n', { mode: 0o600 })
try {
  Deno.statSync(output)
  throw new Error('Эксперимент уже запущен. Сохранённые ответы нельзя повторять.')
} catch (error) {
  if (!(error instanceof Deno.errors.NotFound)) throw error
}
if (!Deno.env.get('GIGACHAT_AUTH_KEY')) throw new Error('GIGACHAT_AUTH_KEY не задан')
if (!Deno.env.get('GIGACHAT_CA_CERT_B64')) {
  const ca = Deno.readFileSync('certs/russian_trusted_ca_bundle.pem')
  Deno.env.set('GIGACHAT_CA_CERT_B64', btoa(String.fromCharCode(...ca)))
}
let caseId = ''
let arm = ''
const send = globalThis.fetch
globalThis.fetch = async (input, init) => {
  const url = new URL(input instanceof Request ? input.url : input)
  const type = url.hostname === 'ngw.devices.sberbank.ru' && url.pathname === '/api/v2/oauth' ? 'oauth'
    : url.hostname === 'api.giga.chat' && url.pathname === '/v1/chat/completions' ? 'completion' : undefined
  if (url.protocol !== 'https:' || !type) throw new Error('Неожиданный сетевой адрес')
  if (state.requests.length >= limit) throw new Error('Лимит фактических отправок исчерпан')
  init?.signal?.throwIfAborted()
  const row: typeof state.requests[number] = { type, caseId, arm }
  state.requests.push(row)
  write()
  const response = await send(input, { ...init, redirect: 'error' })
  row.status = response.status
  write()
  return response
}

let repairs = 0
async function run(candidate: 'A' | 'B' | 'C', item: typeof cases[number], baseline?: string) {
  caseId = item.id
  arm = candidate
  const started = Date.now()
  let calls = 0
  const ask: ChatModel = (model, system, request, timeout) => {
    if (calls++ === 0) return candidate === 'C'
      ? askGigaChat(model, checker, JSON.stringify({ description: item.description, dsl: baseline }), timeout)
      : askGigaChat(model, system, request, timeout)
    if (repairs >= 16) throw new ModelNotReachedError('Лимит дополнительных ремонтов эксперимента исчерпан', 'unavailable')
    repairs++
    return askGigaChat(model, system, request, timeout)
  }
  const result = await generateSite({
    description: item.description, model: DEFAULT_MODEL, askGigaChat: ask,
    deadlineMs: 180_000, requestTimeoutMs: 120_000, minAttemptMs: 20_000,
    systemPrompt: candidate === 'A' ? A : B,
  })
  const dsl = result.document ? serializeDsl(result.document) : null
  state.runs.push({ id: item.id, arm, durationMs: Date.now() - started, dsl, result })
  write()
  console.log(arm, caseId, result.outcome, state.requests.length)
  return dsl
}
for (const [index, item] of cases.entries()) {
  if (index % 2 === 0) await run('A', item)
  const baseline = await run('B', item)
  if (index % 2 !== 0) await run('A', item)
  if (baseline) await run('C', item, baseline)
}
