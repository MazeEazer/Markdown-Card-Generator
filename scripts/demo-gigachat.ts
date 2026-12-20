import { ModelNotReachedError } from '../src/document/generation/generate.ts'
import { askGigaChat } from '../supabase/functions/_shared/gigachat.ts'

try {
  if (!Deno.env.get('GIGACHAT_CA_CERT_B64')) {
    const ca = await Deno.readFile(new URL('../certs/russian_trusted_ca_bundle.pem', import.meta.url))
    Deno.env.set('GIGACHAT_CA_CERT_B64', btoa(String.fromCharCode(...ca)))
  }
} catch (error) {
  console.log(JSON.stringify({ error: {
    message: error instanceof Error ? error.message : String(error), reason: 'unavailable',
  } }))
  Deno.exit()
}

try {
  if (Deno.args.includes('--oauth-check')) {
    const fetchOAuth = globalThis.fetch
    globalThis.fetch = (input, init) => {
      const url = new URL(input instanceof Request ? input.url : input)
      if (url.origin === 'https://ngw.devices.sberbank.ru:9443' && url.pathname === '/api/v2/oauth') {
        return fetchOAuth(input, init)
      }
      if (url.href === 'https://api.giga.chat/v1/chat/completions' &&
          new Headers(init?.headers).get('Authorization')?.startsWith('Bearer ')) {
        return Promise.resolve(Response.json({ choices: [] }))
      }
      throw new Error('В проверке разрешён только запрос OAuth.')
    }
    await askGigaChat('GigaChat-3-Ultra', '', '', 15_000)
    console.log('OAuth-токен получен. Запрос к модели не отправлен.')
  } else {
    const [model, system, description, timeout]: Parameters<typeof askGigaChat> = await new Response(Deno.stdin.readable).json()
    const reply = await askGigaChat(model, system, description, timeout)
    console.log(JSON.stringify({ reply }))
  }
} catch (error) {
  const message = error instanceof Error ? error.message : String(error)
  const reason = error instanceof ModelNotReachedError ? error.reason : undefined
  console.log(JSON.stringify({ error: { message, reason } }))
  if (Deno.args.includes('--oauth-check')) Deno.exit(1)
}
