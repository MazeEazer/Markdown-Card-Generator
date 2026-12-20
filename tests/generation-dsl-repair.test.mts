import { createHash } from 'node:crypto'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { parseDsl, serializeDsl } from '../src/document/dsl.ts'
import { contactLinks } from '../src/document/domain/contactLinks.ts'
import { decodeModelDsl, recoverModelDsl } from '../src/document/generation/decode.ts'
import { buildSystemPrompt, DSL_EXAMPLE } from '../src/document/generation/prompt.ts'
import { validateDocument } from '../src/document/validate.ts'
import { sectionSchema } from '../src/document/schema/document.ts'

const header = ':::header\n# Учебная студия\n:::\n\n'

test('пример системного промпта разбирается и покрывает все типы секций', () => {
  const sectionTypes = sectionSchema.options.map(({ shape }) => shape.type.value)
  const { document } = parseDsl(DSL_EXAMPLE)
  assert.deepEqual(document.sections.map(({ type }) => type).sort(), sectionTypes.sort())
  const prompt = buildSystemPrompt()
  assert(prompt.includes(DSL_EXAMPLE))
  assert(!prompt.includes('"$schema"'))
  assert.deepEqual(validateDocument(document).filter(({ severity }) => severity === 'error'), [])
  const cards = document.sections.find((section) => section.type === 'cards')
  assert.equal(cards?.items.length, 2)
  assert.equal(new Set(cards.items.map(({ title }) => title)).size, 2)
  assert.deepEqual(cards.items.map(({ url }) => url), [
    'https://example.invalid/photo-1', 'https://example.invalid/photo-2',
  ])
  assert(cards.items.every(({ description }) => description?.trim()))
  assert.equal(document.sections.find((section) => section.type === 'map')?.address, 'ПОЛНЫЙ_АДРЕС_ИЗ_ОПИСАНИЯ')
  const services = document.sections.find((section) => section.type === 'services')
  assert.equal(services?.items[0].price, 'от 1200 ₽/час')
  assert.equal(services.items[0].duration, undefined)
  assert.equal(services.items[1].duration, '45 мин')
  assert.match(prompt, /::review\{author="Имя" rating="5" date="Дата"\}/)
  assert.deepEqual(document.sections.find((section) => section.type === 'amenities'), {
    type: 'amenities', title: 'Удобства', items: [{ key: 'Wi-Fi', text: 'в зале ожидания' }, { key: 'Индивидуальные шкафчики' }],
  })
  assert.doesNotMatch(prompt, /header \{name:/)
})

test('v16 меняет только строку об удобствах в точном промпте v13', () => {
  const v13 = readFileSync(new URL('../experiments/md-card-v15-contact-control/prompt-v13.md', import.meta.url), 'utf8')
  const v16 = readFileSync(new URL('../experiments/md-card-v16-amenities/prompt-v16.md', import.meta.url), 'utf8')
  assert.equal(createHash('sha256').update(v13).digest('hex'), 'a19f7e64798d17da6491f1123480c7ec7ad1414a9824081afde895c85c10e660')
  assert.equal(createHash('sha256').update(v16).digest('hex'), '814697c12683a2ab60c554edbd52ff7c5420c3fa4f184728f1cb6b6d6ef7a4f8')
  const withoutAmenities = (prompt: string) => prompt.split('\n').filter(line => !line.startsWith('- amenities:'))
  assert.deepEqual(withoutAmenities(v16), withoutAmenities(v13))
})

test('финальный промпт совпадает с принятым кандидатом и сохраняет незатронутые инструкции v18', () => {
  const v16 = readFileSync(new URL('../experiments/md-card-v16-amenities/prompt-v16.md', import.meta.url), 'utf8')
  const v18 = readFileSync(new URL('../experiments/md-card-v18-amenity-names/prompt-v18.md', import.meta.url), 'utf8')
  assert.equal(createHash('sha256').update(v18).digest('hex'), '34b49c9eee3efac78037fe400381f97ab91005a3cb1a8d96ca2865125e51ff15')
  const withoutAmenities = (prompt: string) => prompt.replace(/^- amenities:.*$/m, '').replace(/:::amenities\[Удобства\]\n[\s\S]*?\n:::/, '')
  assert.equal(withoutAmenities(v18), withoutAmenities(v16))
  const unchanged = (prompt: string) => prompt
    .replace(/^(- Начни с :::header|- Одной строкой ::channels|- Создавай одну секцию :::contacts|- Добавь :::map|:::header\{|::channels\{|:::contacts\[|:::map\[).*$/gm, '')
    .replace(/ business укажи только при точном соответствии категории\./, '')
    .replace(/\n{3,}/g, '\n\n').replace(/\n\n:::\n/g, '\n:::\n')
  const candidate = readFileSync(new URL('../experiments/md-card-v19-map-contacts-control/candidate-prompt.md', import.meta.url), 'utf8')
  const prompt = buildSystemPrompt()
  assert.equal(createHash('sha256').update(candidate).digest('hex'), '54d6d12f50d879460840326070029db641134bfa322bf712e24f00f307b599fa')
  assert.equal(prompt, candidate)
  assert.equal(unchanged(prompt), unchanged(v18))
  assert.doesNotMatch(prompt, /::channels|primary|currency/)
})

test('пример подстановки контактов и окончания документа валиден', () => {
  const example = parseDsl(DSL_EXAMPLE).document
  assert(contactLinks(example.sections.find(({ type }) => type === 'contacts')).every(({ href }) => href === null))
  for (const [channel, fields] of [['phone', 'phone="+7 999 123-45-67"'], ['telegram', 'telegram="public_profile"']] as const) {
    const source = DSL_EXAMPLE.replace(/:::contacts\[Контакты\][^\n]+/, `:::contacts[Контакты]{${fields}}`)
    const { document } = parseDsl(source)
    const contacts = document.sections.find(({ type }) => type === 'contacts')
    assert(contactLinks(contacts).some(({ kind, href }) => kind === channel && href !== null))
    assert.deepEqual(validateDocument(document), [])
    assert.throws(() => parseDsl(source + '\n:::'))
  }
  const reviews = example.sections.find((section) => section.type === 'reviews')!
  assert.equal(reviews.items.length, 2)
  assert.ok(reviews.items[0].rating && reviews.items[0].date)
  assert.equal(reviews.items[1].rating, undefined)
  assert.equal(reviews.items[1].date, undefined)
  assert.ok(reviews.items[1].text.includes('\n\n'))
})

test('системный промпт сохраняет правила фактов, приватности, оформления и контактов', () => {
  const prompt = buildSystemPrompt()
  for (const rule of [
    'Перенеси все явно указанные публичные факты',
    'Сохрани суммы, валюту, единицы, приблизительность, сроки, гарантии, ограничения и отрицания',
    'Не добавляй неподтверждённые реквизиты, услуги, тарифы, удобства, бесплатность, режим и доставку',
    'Если звонки запрещены, опусти phone и действие звонка',
    'только при наличии хотя бы одного явно указанного публичного контактного реквизита',
    'Атрибут address в contacts недопустим.',
    'напиши его словами в text или в описании соответствующей услуги, назвав канал и назначение',
    'кнопка или ссылка его не заменяют',
    'Оформляй проекты в cards: сохрани название, описание и фото каждого проекта вместе в отдельной карточке',
    'Не заменяй полноценную карточку ссылкой в шапке',
    'Закрывай секцию cards один раз после последней карточки',
    '«700 ₽ за час» целиком остаётся в цене',
    '«Длительность» заполняй только при отдельно указанной продолжительности услуги',
    'Не превращай условие в отдельную услугу',
    '«По согласованию» и «договорная» используй только по описанию',
    'только для первой явно указанной публичной физической точки, куда могут прийти посетители',
    'Город, регион, зона обслуживания и место проживания сами по себе не являются основанием для карты',
    'При исключительно дистанционной работе или запрете показа опусти карту',
    'Исключи закрытые значения из всего документа',
    'Пожелания к виду сайта не превращай в факты о бизнесе',
    'не более одного абзаца подзаголовка',
    'Дополнительные описания помести в text',
    'Явно перечисленные общие удобства для посетителей записывай в amenities, а не в text или services',
    'и не дублируй их в других секциях',
    'amenities: список - :amenity[Название удобства]{text="уточнение"}',
    'В квадратных скобках пиши естественное русскоязычное название из описания',
    'Машинные ключи не используй',
    'В text записывай только сведения, которых ещё нет в названии',
    'Если уточнения нет, опусти text',
    'Сохраняй условия, ограничения, сезонность, стоимость и привязку к объекту',
    'Бесплатность указывай только у того удобства, для которого она явно названа',
    'Если условие нельзя точно передать в amenities, сохрани его в секцию text: смысл важнее типа секции',
    'Отрицание или отсутствие удобства передай словами в секцию text, не через :amenity',
    'Заданные пары вопрос–ответ помещай в accordion',
    'Отзывы оформляй в reviews',
    'author, date и rating указывай только при явном наличии в описании, дату не додумывай',
    'Перед ответом сверь каждый факт, удобство, явно указанное назначение контакта и ссылку с описанием',
    'Избегай дублей между секциями',
  ]) assert(prompt.includes(rule), rule)
  assert.doesNotMatch(prompt, /\+7 999 123-45-67|\+7 000 000-00-00|garden@example\.org|::::cards|::::accordion/)
})

test('лишние абзацы шапки восстанавливаются вместе с названием, оформлением и контактами', async () => {
  const { generateSite } = await import('../src/document/generation/generate.ts')
  const source = `:::header{theme="minimal" accent="#315C42"}
# Локальная мастерская

Ремонт туристического снаряжения

Снаряжению — **вторую жизнь**.

Принимаем вещи по записи.

- [Портфолио](https://example.invalid/projects "link")
:::

:::contacts[Контакты]{email="workshop@example.invalid" telegram="public_profile"}
:::`
  const error = 'Шапка: После названия ожидаются описание и список ссылок.'
  assert.throws(() => parseDsl(source), { message: error })
  const decoded = decodeModelDsl(source)
  assert(!decoded.ok)
  assert.deepEqual(decoded.diagnostics, [{ severity: 'error', code: 'dsl-syntax', message: error }])

  const requests: string[] = []
  const result = await generateSite({
    description: 'Мастерская ремонтирует туристическое снаряжение. https://example.invalid/projects, workshop@example.invalid и Telegram @public_profile.', model: 'GigaChat-3-Ultra', deadlineMs: 10_000,
    askGigaChat: async (_model, _prompt, request) => {
      requests.push(request)
      return { text: source }
    },
  })
  assert.equal(requests.length, 2)
  assert.match(requests[1], /Верни весь документ Markdown DSL/)
  assert.equal(result.outcome, 'recovered')
  assert.equal(result.failureReason, 'invalid-dsl')
  assert(result.document)
  assert.deepEqual(result.document, {
    name: 'Локальная мастерская',
    title: 'Ремонт туристического снаряжения',
    theme: 'minimal',
    accent: '#315C42',
    links: [{ label: 'Портфолио', url: 'https://example.invalid/projects', icon: 'link' }],
    sections: [
      { type: 'text', title: 'Описание', content: 'Снаряжению — **вторую жизнь**.\n\nПринимаем вещи по записи.' },
      { type: 'contacts', title: 'Контакты', email: 'workshop@example.invalid', telegram: 'public_profile' },
    ],
  })
  assert.deepEqual(parseDsl(serializeDsl(result.document)).document, result.document)
  assert(result.diagnostics?.some(({ code, message }) => code === 'recovery-syntax' && message.includes('Дополнительные абзацы')))
})

test('перенос абзаца шапки сохраняет проверку URL, контактов и повторных атрибутов', () => {
  const source = `:::header{avatar="не URL"}
# Студия

Короткое описание

Дополнительное описание.
:::

:::contacts[Контакты]{email="не почта" website="не URL" telegram="public_profile"}
:::

:::text[Условия]
Работаем по записи.
:::`
  const result = recoverModelDsl(source)
  assert(result?.document)
  assert.equal(result.document.avatar, undefined)
  assert.deepEqual(result.document.sections.find(({ type }) => type === 'contacts'),
    { type: 'contacts', title: 'Контакты', telegram: 'public_profile' })
  for (const field of ['header.avatar', 'sections[1].email', 'sections[1].website']) {
    assert(result.diagnostics.some((issue) => issue.code === 'recovery-loss' && issue.field === field), field)
  }
  const duplicateHeader = source.replace('{avatar="не URL"}', '{theme="minimal" theme="glass"}')
  const duplicateChannel = source.replace('telegram="public_profile"', 'telegram="public_profile" telegram="other_profile"')
  for (const duplicate of [duplicateHeader, duplicateChannel]) {
    assert.throws(() => parseDsl(duplicate))
    const invalid = recoverModelDsl(duplicate)
    assert.equal(invalid?.document.name, duplicate === duplicateHeader ? 'Новый сайт' : 'Студия')
    assert.deepEqual(invalid.document.sections.at(-1), { type: 'text', title: 'Условия', content: 'Работаем по записи.' })
    assert(invalid.diagnostics.some(({ code, message }) => code === 'recovery-syntax' && message.includes('Повторный атрибут')))
  }
})

test('запросы ремонта напоминают про отсутствие закрывающей строки у ::review', async () => {
  const { generateSite } = await import('../src/document/generation/generate.ts')
  const broken = header + ':::reviews[Отзывы]\n::review{author="Анна"}\n> Первый.\n:::\n::review{author="Максим"}\n> Второй.\n:::'
  const requests: string[] = []
  const result = await generateSite({
    description: 'Отзывы Анны и Максима.', model: 'GigaChat-3-Ultra', deadlineMs: 10_000,
    askGigaChat: async (_model, _prompt, request) => {
      requests.push(request)
      return { text: broken }
    },
  })
  assert.equal(result.outcome, 'recovered')
  assert.equal(requests.length, 2)
  assert.match(requests[1], /У ::card, ::review и ::question нет своей закрывающей строки/)
  const reviews = result.document?.sections[0]
  assert.equal(reviews?.type, 'reviews')
  assert.deepEqual(reviews.items.map(({ author }) => author), ['Анна', 'Максим'])
})

test('восстановление возвращает соседний отзыв с метаданными, абзацами и двойной лишней оградой', () => {
  const source = header + [
    ':::reviews[Отзывы]\n::review{author="Вера" rating="5" date="2 мая 2026"}\n> Первый.\n:::\n::review{author="Максим" date="6 мая 2026"}\n> Второй.\n>\n> Новый абзац.\n:::\n:::',
    ':::text[Условия]\nВход по записи.\n:::',
  ].join('\n\n')
  assert.equal(decodeModelDsl(source).ok, false)
  const recovered = recoverModelDsl(source)
  assert(recovered?.document)
  assert.deepEqual(recovered.document.sections, [
    { type: 'reviews', title: 'Отзывы', items: [
      { author: 'Вера', rating: '5', date: '2 мая 2026', text: 'Первый.' },
      { author: 'Максим', date: '6 мая 2026', text: 'Второй.\n\nНовый абзац.' },
    ] },
    { type: 'text', title: 'Условия', content: 'Вход по записи.' },
  ])
  assert.deepEqual(parseDsl(serializeDsl(recovered.document)).document, recovered.document)
})

test('неоднозначный и повреждённый отзывы отмечаются отдельно как утраченные', () => {
  const source = header + [
    ':::reviews[Отзывы]\n::review{author="Анна"}\n> Первый.\n\n::review{author="Борис"}\nТекст без цитаты.\n:::',
    ':::text[Условия]\nВход по записи.\n:::',
    '::review{author="Максим"}\n> Второй.\n:::',
  ].join('\n\n')
  const recovered = recoverModelDsl(source)
  assert(recovered?.document)
  const reviews = recovered.document.sections[0]
  assert.equal(reviews.type, 'reviews')
  assert.deepEqual(reviews.items.map(({ author }) => author), ['Анна'])
  const losses = recovered.diagnostics.filter(({ code }) => code === 'recovery-loss')
  assert.equal(losses.length, 2)
  assert.match(losses[0].message, /Борис/)
  assert.match(losses[1].message, /Максим/)
})

test('ссылка в шапке не заполняет канал и допускается без секции контактов', async () => {
  const { generateSite } = await import('../src/document/generation/generate.ts')
  const source = header.replace('\n:::', '\n\n- [Telegram](https://t.me/public_profile)\n:::')
  const result = await generateSite({
    description: 'Портфолио в Telegram https://t.me/public_profile.', model: 'GigaChat-3-Ultra', deadlineMs: 10_000,
    askGigaChat: async () => ({ text: source }),
  })
  assert.equal(result.outcome, 'success')
  assert.equal(result.attempts.length, 1)
  assert(result.document)
  assert.deepEqual(result.document.sections, [])
  assert.deepEqual(result.document.links, [{ label: 'Telegram', url: 'https://t.me/public_profile' }])
})

test('восстановление сообщает о потерянной секции с типом и заголовком', () => {
  const source = header + [
    ':::text[О нас]\nТекст.\n:::',
    ':::accordion[Вопросы]\n:::question[Запись?]\nДа.\n:::\n::::',
  ].join('\n\n')
  const recovered = recoverModelDsl(source)
  assert(recovered?.document)
  assert.deepEqual(recovered.document.sections.map(({ type }) => type), ['text'])
  const loss = recovered.diagnostics.find(({ code, field }) => code === 'recovery-loss' && field === 'sections[1]')
  assert(loss)
  assert.match(loss.message, /«Вопросы»/)
  assert.match(loss.message, /accordion/)
})

test('декодер отклоняет незакрытую директиву и не дописывает её сам', () => {
  const source = header + ':::text[О занятиях]\nДоступны **индивидуальные** занятия.'
  assert.throws(() => parseDsl(source))
  const result = decodeModelDsl(source)
  assert(!result.ok)
  assert.equal(result.source, source)
  assert.equal(result.diagnostics[0].code, 'dsl-syntax')
})

test('декодер не превращает подпись YAML-блока в title', () => {
  const source = header + ':::cards[Проекты]\nitems:\n  - title: Учебный проект\n    url: https://example.org\n:::'
  assert.throws(() => parseDsl(source))
  const result = decodeModelDsl(source)
  assert(!result.ok)
  assert.equal(result.source, source)
})

test('неоднозначный ответ остаётся для запроса исправления без удаления данных', () => {
  for (const body of [
    ':::contacts[Контакты]\nЭлектронная почта: test@example.org',
    ':::reviews[Отзывы]\ntitle: Другая подпись\nitems: []\n:::',
    ':::text[Текст]\nАбзац\n\n:::map[Адрес]',
    ':::text[Текст]\n```js\nconsole.log(1)',
    ':::code[Пример]\n```js\nconsole.log(1)',
  ]) {
    const source = header + body
    const decoded = decodeModelDsl(source)
    assert(!decoded.ok, body)
    assert.equal(decoded.source, source)
  }
})

test('конфликт двух телефонов и псевдоним YAML остаются ошибками декодирования', () => {
  const conflicting = ':::header{phone="+7 900 000-00-00"}\n# Учебная студия\n\n::channels{phone="+7 900 111-11-11"}\n:::'
  const alias = ':::header\nname: &name Учебная студия\ncontacts:\n  email: *name\n:::'
  for (const source of [conflicting, alias]) {
    const decoded = decodeModelDsl(source)
    assert(!decoded.ok)
    assert.equal(decoded.source, source)
  }
})

test('повреждённые карточки и FAQ восстанавливаются по отдельным элементам', () => {
  const raw = header + [
    ':::cards[Проекты]\n::card[Исправная]\n> Описание.\n\n::card[[Неоднозначная](https://example.org "link")]\n> Текст.\n\n::card[Следующая]\n:::',
    ':::accordion[FAQ]\n::question[Повреждённый?]\nСтрока без цитаты.\n\n::question[Исправный?]\n> Да.\n:::',
    ':::map[Адрес]{address="ул. Мира, 10"}\n:::',
  ].join('\n\n')
  assert.equal(decodeModelDsl(raw).ok, false)
  const result = recoverModelDsl(raw)
  assert(result?.document)
  assert.deepEqual(result.document.sections, [
    { type: 'cards', title: 'Проекты', items: [{ title: 'Исправная', description: 'Описание.' }, { title: 'Следующая' }] },
    { type: 'accordion', title: 'FAQ', items: [{ title: 'Исправный?', content: 'Да.' }] },
    { type: 'map', title: 'Адрес', address: 'ул. Мира, 10' },
  ])
  assert.equal(result.diagnostics.filter(({ code }) => code === 'recovery-loss').length, 2)
})

test('восстановление не подставляет рубли вместо валюты прежней шапки', () => {
  const services = ':::services[Услуги]\n| Название | Цена |\n| --- | --- |\n| Осмотр | 50 |\n:::'
  const source = header.replace(':::header', ':::header{currency="USD"}') + services
  assert(!decodeModelDsl(source).ok)
  assert.equal(recoverModelDsl(source), undefined)
})
