import { askGigaChat } from '../supabase/functions/_shared/gigachat.ts'

const [, system, description, timeout] = await new Response(Deno.stdin.readable).json()
console.log(JSON.stringify(await askGigaChat('GigaChat-3-Ultra', system, description, timeout)))
