import { handleGenerate } from '../supabase/functions/generate-site/handler.ts'
import { parseDsl } from '../src/document/dsl.ts'
import { DSL_EXAMPLE } from '../src/document/generation/prompt.ts'

Deno.test('серверная функция разбирает Markdown DSL в окружении Deno', async () => {
  const expected = parseDsl(DSL_EXAMPLE).document
  if (expected.sections.length !== 11) throw new Error('В примере должны разбираться все секции')
  const response = await handleGenerate(new Request('http://127.0.0.1/generate-site', {
    method: 'POST',
    headers: { Authorization: 'Bearer fixture', 'Content-Type': 'application/json' },
    body: JSON.stringify({ description: 'Садовая мастерская, Тверь. Публичная почта garden@example.org.' }),
  }), {
    getUserId: async () => 'local-fixture',
    siteBelongsToUser: async () => false,
    countRuns: async () => 0,
    insertLogs: async () => {},
    askGigaChat: async () => ({ text: ':::header\n# Садовая мастерская\n:::\n\n:::contacts[Контакты]{email="garden@example.org"}\n:::',
      finishReason: 'stop' }),
    params: {}, dailyLimit: 20, unlimitedUsers: new Set(),
  })
  const { outcome, dsl } = await response.json()
  if (response.status !== 200 || outcome !== 'success' || parseDsl(dsl).document.sections.find((section) => section.type === 'contacts')?.email !== 'garden@example.org') {
    throw new Error('Обработчик не вернул валидный документ с контактами')
  }
})
