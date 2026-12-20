import assert from 'node:assert/strict'
import { test } from 'node:test'
import { generateSite, MAX_ATTEMPTS, MAX_BLOCK_REPAIRS } from '../src/document/generation/generate.ts'

const header = ':::header\n# Борода\n:::'
const about = ':::text[О нас]\nРаботаем с 2010 года.\n:::'
const brokenServices = ':::services[Услуги]\n| Название | Цена |\n| --- | --- |\n| | 1500 |\n:::'
const fixedServices = ':::services[Услуги]\n| Название | Цена |\n| --- | --- |\n| Стрижка | 1500 |\n:::'
const description = 'Барбершоп Борода. Работаем с 2010 года. Стрижка 1500 руб.'

test('точечный ремонт отправляет только сломанную секцию и сохраняет остальные', async () => {
  const raw = [header, about, brokenServices].join('\n\n')
  const requests: string[] = []
  const result = await generateSite({
    description, model: 'GigaChat-3-Ultra', deadlineMs: 10_000,
    askGigaChat: async (_model, _prompt, request) => {
      requests.push(request)
      return { text: requests.length === 1 ? raw : fixedServices }
    },
  })

  assert.equal(result.outcome, 'success')
  assert.equal(requests.length, 2)
  assert.match(requests[1], /Цена/u)
  assert.doesNotMatch(requests[1], /:::text\[О нас\]/u)
  assert.deepEqual(result.document?.sections, [
    { type: 'text', title: 'О нас', content: 'Работаем с 2010 года.' },
    { type: 'services', title: 'Услуги', items: [{ title: 'Стрижка', price: '1500' }] },
  ])
})

test('несколько повреждённых секций ремонтируются одним запросом', async () => {
  const brokenTable = ':::table[Цены]\n| Услуга | Цена |\n| --- | --- |\n| Стрижка |\n:::'
  const fixedTable = ':::table[Цены]\n| Услуга | Цена |\n| --- | --- |\n| Стрижка | 1500 |\n:::'
  const raw = [header, about, brokenServices, brokenTable].join('\n\n')
  const requests: string[] = []
  const result = await generateSite({
    description, model: 'GigaChat-3-Ultra', deadlineMs: 10_000,
    askGigaChat: async (_model, _prompt, request) => {
      requests.push(request)
      return { text: requests.length === 1 ? raw : [fixedServices, fixedTable].join('\n\n') }
    },
  })

  assert.equal(result.outcome, 'success')
  assert.equal(requests.length, 2)
  assert.match(requests[1], /Блок 1/u)
  assert.match(requests[1], /Блок 2/u)
  assert.doesNotMatch(requests[1], /:::text\[О нас\]/u)
  assert.deepEqual(result.document?.sections, [
    { type: 'text', title: 'О нас', content: 'Работаем с 2010 года.' },
    { type: 'services', title: 'Услуги', items: [{ title: 'Стрижка', price: '1500' }] },
    { type: 'table', title: 'Цены', headers: ['Услуга', 'Цена'], rows: [['Стрижка', '1500']] },
  ])
})

test('ответ точечного ремонта свободным текстом помечается как частичное восстановление', async () => {
  const replies = [[header, brokenServices].join('\n\n'), ':::text[Услуги]\nСтрижка 1500 руб.\n:::']
  const result = await generateSite({
    description, model: 'GigaChat-3-Ultra', deadlineMs: 10_000,
    askGigaChat: async () => ({ text: replies.shift()! }),
  })
  assert.equal(result.outcome, 'recovered')
  assert.equal(result.attempts.length, 2)
  assert.equal(result.document?.sections[0]?.type, 'text')
  assert(result.fixedCodes.includes('section-downgraded'))
})

test('замена непустого contacts сохраняет назначение и ссылки секции', async () => {
  const content = 'Для записи звоните, а вопросы о занятиях присылайте на почту.'
  const broken = `:::contacts[Контакты]{phone="+7 900 000-41-15" email="studio@example.org"}\n${content}\n:::`
  const restored = content + '\n\n[Телефон](tel:+79000004115) · [Почта](mailto:studio@example.org)'
  const replacement = `:::text[Запись и вопросы]\n${restored}\n:::`
  const replies = [[header, about, broken].join('\n\n'), replacement]
  const result = await generateSite({
    description: `${content} Телефон +7 900 000-41-15, почта studio@example.org.`,
    model: 'GigaChat-3-Ultra', deadlineMs: 10_000,
    askGigaChat: async () => ({ text: replies.shift()! }),
  })

  assert.equal(result.outcome, 'recovered')
  assert.equal(result.attempts.length, 2)
  assert.match(result.attempts[1].request, /верни одну секцию :::text/u)
  assert(result.fixedCodes.includes('section-downgraded'))
  assert(result.document)
  assert.deepEqual(result.document.sections, [
    { type: 'text', title: 'О нас', content: 'Работаем с 2010 года.' },
    { type: 'text', title: 'Запись и вопросы', content: restored },
  ])

})

test('после двух неудачных точечных ремонтов запускается полный повтор', async () => {
  const brokenTable = ':::table[Цены]\n| Услуга |\n| --- |\n| Стрижка | 1500 |\n:::'
  const raw = [header, about, brokenTable].join('\n\n')
  const retry = [header, about, ':::table[Цены]\n| Услуга |\n| --- |\n| Стрижка |\n:::'].join('\n\n')
  const requests: string[] = []
  const result = await generateSite({
    description, model: 'GigaChat-3-Ultra', deadlineMs: 10_000,
    askGigaChat: async (_model, _prompt, request) => {
      requests.push(request)
      if (requests.length === 1) return { text: raw }
      if (requests.length <= 1 + MAX_BLOCK_REPAIRS) return { text: 'Не могу исправить этот блок.' }
      return { text: retry }
    },
  })

  assert.equal(result.outcome, 'success')
  assert.equal(requests.length, 1 + MAX_BLOCK_REPAIRS + 1)
  assert.equal(requests.filter((request) => request.includes('Исправь только перечисленные блоки')).length, MAX_BLOCK_REPAIRS)
  assert.deepEqual(result.document?.sections, [
    { type: 'text', title: 'О нас', content: 'Работаем с 2010 года.' },
    { type: 'table', title: 'Цены', headers: ['Услуга'], rows: [['Стрижка']] },
  ])
})

test('неудачный точечный запрос расходует общий дедлайн', async () => {
  const brokenTable = ':::table[Цены]\n| Услуга |\n| --- |\n| Стрижка | 1500 |\n:::'
  const raw = [header, brokenTable].join('\n\n')
  let now = 0
  const timeouts: number[] = []
  const result = await generateSite({
    description, model: 'GigaChat-3-Ultra', deadlineMs: 10_000, now: () => now,
    askGigaChat: async (_model, _prompt, _request, timeout) => {
      timeouts.push(timeout)
      if (timeouts.length === 1) {
        now += 7_000
        return { text: raw }
      }
      now += 3_000
      throw new Error('Время ожидания истекло')
    },
  })

  assert.equal(result.outcome, 'recovered')
  assert.equal(result.failureReason, 'deadline')
  assert.deepEqual(timeouts, [10_000, 3_000])
  assert.equal(result.attempts.filter(({ error }) => error).length, 1)
})

test('запуск не превышает два полных и два точечных запроса', async () => {
  const brokenTable = ':::table[Цены]\n| Услуга |\n| --- |\n| Стрижка | 1500 |\n:::'
  const raw = [header, about, brokenTable].join('\n\n')
  let calls = 0
  const result = await generateSite({
    description, model: 'GigaChat-3-Ultra', deadlineMs: 30_000,
    askGigaChat: async () => { calls++; return { text: raw } },
  })

  assert.equal(result.outcome, 'recovered')
  assert.equal(calls, MAX_ATTEMPTS + MAX_BLOCK_REPAIRS)
  assert.equal(result.attempts.length, calls)
})

test('после неудачных ремонтов закрытая повреждённая секция сохраняется как текст', async () => {
  const block = ':::contacts[Как записаться]\nДля записи напишите на указанную почту.\n:::'
  const result = await generateSite({
    description, model: 'GigaChat-3-Ultra', deadlineMs: 30_000,
    askGigaChat: async () => ({ text: [header, about, block].join('\n\n') }),
  })
  assert.equal(result.outcome, 'recovered')
  assert.deepEqual(result.document?.sections.at(-1), {
    type: 'text', title: 'Как записаться', content: 'Для записи напишите на указанную почту.',
  })
})
test('резерв выбирает поздний пригодный источник, а строгий повтор принимается сразу', async () => {
  const outside = '\n\nПояснение вне DSL.'
  const full = [header, fixedServices, about].join('\n\n')
  const short = [header, fixedServices].join('\n\n')
  for (const [second, outcome] of [[short + outside, 'recovered'], [short, 'success']]) {
    const replies = [full + outside, second]
    const result = await generateSite({
      description, model: 'GigaChat-3-Ultra', deadlineMs: 10_000,
      askGigaChat: async () => ({ text: replies.shift()! }),
    })
    assert.equal(result.outcome, outcome)
    assert.equal(result.attempts.length, 2)
    assert.equal(result.selectedAttempt, 2)
    assert.deepEqual(result.document?.sections.map(({ type }) => type), ['services'])
  }
})

test('при восстановлении полезные секции без имени сохраняются', async () => {
  const replies = [[':::header\n:::', about, fixedServices].join('\n\n'), 'Пояснение вне DSL.']
  const result = await generateSite({
    description, model: 'GigaChat-3-Ultra', deadlineMs: 10_000,
    askGigaChat: async () => ({ text: replies.shift()! }),
  })
  assert.equal(result.selectedAttempt, 1)
  assert.equal(result.document?.name, 'Новый сайт')
  assert.equal(result.document?.sections.length, 2)
})

test('первый пригодный ремонт принимается с одним отзывом', async () => {
  const firstReview = '::review{author="Анна"}\n> Первый.'
  const secondReview = '::review{author="Максим"}\n> Второй.'
  const repaired = `:::reviews[Отзывы]\n${firstReview}\n:::`
  const raw = [header, `:::reviews[Отзывы]\n${firstReview}\n\n${secondReview}\n:::\n:::`, about].join('\n\n')
  const replies = [raw, repaired, repaired, raw]
  const result = await generateSite({
    description, model: 'GigaChat-3-Ultra', deadlineMs: 10_000,
    askGigaChat: async () => ({ text: replies.shift()! }),
  })
  assert.equal(result.outcome, 'success')
  assert.equal(result.attempts.length, 2)
  const reviews = result.document?.sections[0]
  assert.equal(reviews?.type, 'reviews')
  assert.equal(reviews.items.length, 1)
  assert.equal(result.document?.sections[1]?.type, 'text')
})

test('лишняя закрывающая строка после reviews ремонтируется точечно', async () => {
  const broken = ':::reviews[Отзывы]\n::review{author="Анна"}\n> Всё хорошо.\n:::\n:::'
  const fixed = ':::reviews[Отзывы]\n::review{author="Анна"}\n> Всё хорошо.\n:::'
  const raw = [header, broken, ':::map[Адрес]{address="ул. Садовая, 8"}\n:::'].join('\n\n')
  const requests: string[] = []
  const result = await generateSite({
    description, model: 'GigaChat-3-Ultra', deadlineMs: 10_000,
    askGigaChat: async (_model, _prompt, request) => {
      requests.push(request)
      return { text: requests.length === 1 ? raw : fixed }
    },
  })
  assert.equal(result.outcome, 'success')
  assert.equal(requests.length, 2)
  assert.match(requests[1], /:::\n:::/)
  assert.match(requests[1], /лишнюю закрывающую строку/)
  assert.equal(result.document?.sections[0]?.type, 'reviews')
  assert.equal(result.document?.sections[1]?.type, 'map')
})

test('прежняя вложенная форма FAQ ремонтируется в плоскую', async () => {
  const broken = ':::accordion[Вопросы]\n:::question[Запись?]\nДа.\n:::\n::::'
  const fixed = ':::accordion[Вопросы]\n::question[Запись?]\n> Да.\n:::'
  const raw = [header, broken].join('\n\n')
  const requests: string[] = []
  const result = await generateSite({
    description, model: 'GigaChat-3-Ultra', deadlineMs: 10_000,
    askGigaChat: async (_model, _prompt, request) => {
      requests.push(request)
      return { text: requests.length === 1 ? raw : fixed }
    },
  })
  assert.equal(result.outcome, 'success')
  assert.equal(requests.length, 2)
  assert.match(requests[1], /У ::card, ::review и ::question нет своей закрывающей строки/)
  assert.deepEqual(result.document?.sections, [
    { type: 'accordion', title: 'Вопросы', items: [{ title: 'Запись?', content: 'Да.' }] },
  ])
})

test('повреждённый отзыв исправляется точечным запросом с новой формой цитаты', async () => {
  const damaged = ':::reviews[Отзывы]\n::review{author="Анна"}\nСогласовали макет.\n:::'
  const repaired = ':::reviews[Отзывы]\n::review{author="Анна"}\n> Согласовали макет.\n>\n> Передали файл вовремя.\n:::'
  const replies = [[header, about, damaged].join('\n\n'), repaired]
  const result = await generateSite({
    description, model: 'GigaChat-3-Ultra', deadlineMs: 30_000,
    askGigaChat: async () => ({ text: replies.shift()! }),
  })
  assert.equal(result.outcome, 'success')
  assert.equal(result.attempts.length, 2)
  assert.match(result.attempts[1].request, /У ::card, ::review и ::question нет своей закрывающей строки/)
  assert.deepEqual(result.document?.sections.at(-1), {
    type: 'reviews', title: 'Отзывы', items: [{ author: 'Анна', text: 'Согласовали макет.\n\nПередали файл вовремя.' }],
  })
})

test('удалённый primary ремонтируется как неизвестный атрибут секции', async () => {
  const clean = ':::contacts[Контакты]{email="workshop@example.invalid"}\n:::'
  const legacy = clean.replace('}', ' primary="website"}')
  const replies = [[header, about, legacy].join('\n\n'), clean]
  const result = await generateSite({
    description, model: 'GigaChat-3-Ultra', deadlineMs: 10_000,
    askGigaChat: async () => ({ text: replies.shift()! }),
  })
  assert.equal(result.outcome, 'success')
  assert.equal(result.attempts.length, 2)
  assert.deepEqual(result.document?.sections.at(-1), { type: 'contacts', title: 'Контакты', email: 'workshop@example.invalid' })
})
