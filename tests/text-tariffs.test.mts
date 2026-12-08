import assert from 'node:assert/strict'
import { test } from 'node:test'
import { parseDsl, serializeDsl } from '../src/document/dsl.ts'
import { formatPrice } from '../src/document/domain/price.ts'
import { generateSite } from '../src/document/generation/generate.ts'
import { validateDocument } from '../src/document/validate.ts'
import { createServer } from 'vite'

const fares = ['1500', '500 ₽', '1500–2000', 'от 400', '500 ₽/час', '800 ₽ с человека', 'бесплатно по средам']
const input = {
  name: 'Мастерская', sections: [{
    type: 'services' as const, title: 'Услуги',
    items: fares.map((price, i) => ({ title: 'Услуга ' + i, price })),
  }],
}

test('текстовые тарифы обратимы, видимы дословно и не становятся числами в JSON-LD', async (t) => {
  const vite = await createServer({ server: { middlewareMode: true, ws: false }, envDir: false })
  t.after(() => vite.close())
  const { headTags } = await vite.ssrLoadModule('/src/lib/structuredData.ts')
  const { document } = parseDsl(serializeDsl(input))
  assert.deepEqual(document, input)
  assert.deepEqual(validateDocument(document).map(({ code }) => code), ['no-contacts'])
  const tags = headTags(document)
  const json = JSON.parse(/<script type="application\/ld\+json">([^<]+)<\/script>/.exec(tags)![1])
  const offers = json.hasOfferCatalog.itemListElement
  assert.deepEqual(offers.map(({ price }: { price?: string }) => price), ['1500', '500', ...Array(5).fill(undefined)])
  assert(!tags.includes('priceSpecification'))
  for (const fare of fares.slice(4)) assert.equal(formatPrice(fare), fare)
})

test('первичный DSL сохраняет текст цены; перенос старой ставки требует связи с услугой', async () => {
  const source = {
    name: 'Прокат', sections: [{ type: 'services' as const, title: 'Тарифы', items: [
      { title: 'Лодка', price: '500', duration: 'час' },
      { title: 'Каяк', price: '800 ₽ с человека', duration: '45 минут' },
      { title: 'Вход', price: 'бесплатно по средам' },
    ] }],
  }
  const description = 'Лодка — 500 ₽ за час. Каяк — 800 ₽ с человека, длительность 45 минут. Вход бесплатно по средам.'
  const result = await generateSite({
    description, model: 'GigaChat-3-Ultra', deadlineMs: 10000,
    askGigaChat: async () => ({ text: serializeDsl(source), finishReason: 'stop' }),
  })
  assert.equal(result.outcome, 'valid')
  assert.deepEqual(result.document?.sections[0], { ...source.sections[0], items: [
    { title: 'Лодка', price: '500 ₽ за час' }, source.sections[0].items[1], source.sections[0].items[2],
  ] })
})
