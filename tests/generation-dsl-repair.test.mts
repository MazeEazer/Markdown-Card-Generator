import assert from 'node:assert/strict'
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
  assert.match(prompt, /Каждый отзыв начинается с ::review с необязательными author, rating, date/)
  assert.doesNotMatch(prompt, /header \{name:/)
})

test('шаблоны контактов и завершения используют штатную грамматику', () => {
  const prompt = buildSystemPrompt()
  const [phone, telegram] = ['Телефон', 'Telegram'].map((label) => {
    const template = prompt.match(new RegExp(label + ':\\n(:::header[\\s\\S]*?\\n:::)'))![1]
    assert(contactLinks(parseDsl(template).document).every(({ href }) => href === null))
    return template
      .replace('НОМЕР_ИЗ_ОПИСАНИЯ', '+7 999 123-45-67')
      .replace('ИМЯ_ИЗ_ОПИСАНИЯ', 'public_profile')
  })
  for (const [source, channel] of [[phone, 'phone'], [telegram, 'telegram']] as const) {
    const { document } = parseDsl(source)
    assert.equal(document.contacts?.primary, channel)
    assert.ok(channel === 'phone' ? document.phone : document.contacts?.telegram)
    assert.deepEqual(validateDocument(document), [])
  }
  const end = prompt.match(/Верный конец:\n([\s\S]*?)\nНеверный конец \(лишняя последняя строка\):\n([\s\S]*?)\n\n/)!
  assert.deepEqual(validateDocument(parseDsl(phone + '\n\n' + end[1]).document), [])
  assert.throws(() => parseDsl(phone + '\n\n' + end[2]))
  const reviews = parseDsl(DSL_EXAMPLE).document.sections.find((section) => section.type === 'reviews')!
  assert.equal(reviews.items.length, 2)
  assert.ok(reviews.items[0].rating && reviews.items[0].date)
  assert.equal(reviews.items[1].rating, undefined)
  assert.ok(reviews.items[1].date && reviews.items[1].text.includes('\n\n'))
})

test('системный промпт отделяет оформление от фактов и заполняет только предоставленные контакты', () => {
  const prompt = buildSystemPrompt()
  assert.match(prompt, /Сохраняй все предоставленные публичные контакты и ссылки без искажений\. Отсутствующие поля опускай\./)
  assert.match(prompt, /почту — в email директивы ::contacts/)
  assert.match(prompt, /ссылку https:\/\/t\.me\/имя — в telegram этим именем/)
  assert.match(prompt, /Не заменяй контакт обычной Markdown-ссылкой и не дублируй его в списке links/)
  assert.match(prompt, /Остальные ссылки, для которых нет подходящего поля, в том числе портфолио, сохраняй дословно в списке ссылок/)
  assert.match(prompt, /Не заполняй phone и не создавай действие звонка, если звонки явно запрещены/)
  assert.match(prompt, /В reviews у ::review нет закрывающей строки: ::: ставь один раз — после последнего отзыва секции, не вставляй ::: между отзывами/)
  assert.match(prompt, /в теле карточки Markdown-ссылки не пиши/)
  assert.match(prompt, /вопросы с ответами оформляй только как accordion/)
  assert.match(prompt, /Пожелания к оформлению сайта применяй только через поддерживаемые theme и accent/)
  assert.match(prompt, /Реальные характеристики бизнеса, в том числе его интерьер, цвета и материалы, сохраняй/)
  assert.match(prompt, /Закрытые значения исключай из всего документа, включая пояснения/)
  assert.match(prompt, /Одного города или региона недостаточно\. Без такого адреса или при явной просьбе не показывать карту опусти map/)
  assert.match(prompt, /hours — только регулярные часы работы\. Разовые события, время заезда и выезда сохрани в text/)
  assert.match(prompt, /Отсутствие удобства укажи в text без положительного ключа/)
  assert.match(prompt, /Используй business только при точном соответствии категории описанию/)
  assert.match(prompt, /Избегай бессмысленного дублирования, но не удаляй исходные сведения и необходимые смысловые связи ради устранения повторов/)
  assert.doesNotMatch(prompt, /\+7 999 123-45-67/)
  assert.doesNotMatch(prompt, /\+7 000 000-00-00|garden_example|garden@example\.org|https:\/\/example\.org\/gardens/)
  assert.match(prompt, /Все реквизиты, адреса, цены, телефоны и имена в примерах — только синтаксис/)
  assert.match(prompt, /текст в кавычках после URL — только код иконки строчными латинскими буквами/i)
  assert.match(prompt, /Неверно писать в кавычках заголовок или название сервиса/)
  assert.match(prompt, /Если в описании несколько названных проектов с описанием или ссылкой/)
  assert.match(prompt, /назначение почты и телефона сохраняй дословно/)
  assert.match(prompt, /Не приписывай цену или ставку другой услуге/)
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
  assert.match(requests[1], /В секции reviews у ::review нет закрывающей строки/)
  assert.match(requests[1], /лишняя вторая ::: после последнего отзыва — ошибка/)
  assert.match(requests[1], /В cards и accordion внешняя ограда — четыре двоеточия/)
  assert.match(requests[1], /Перепиши ошибочные места заново/)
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

test('незаполненный primary отправляет шапку на полный повтор и удаляется при восстановлении', async () => {
  const { generateSite } = await import('../src/document/generation/generate.ts')
  const source = header.replace('\n:::', '\n\n- [Telegram](https://t.me/public_profile)\n\n::contacts{primary="telegram" email="desk@example.org"}\n:::')
  const requests: string[] = []
  const result = await generateSite({
    description: 'Почта desk@example.org и Telegram.', model: 'GigaChat-3-Ultra', deadlineMs: 10_000,
    askGigaChat: async (_model, _prompt, request) => {
      requests.push(request)
      return { text: source }
    },
  })
  assert.equal(result.outcome, 'recovered')
  assert.equal(requests.length, 2)
  assert.match(requests[1], /Заполните контакт для главной кнопки/)
  assert(result.document)
  assert.deepEqual(result.document.contacts, { email: 'desk@example.org' })
  assert.equal(contactLinks(result.document).some(({ href }) => href.startsWith('tel:')), false)
  assert.equal(result.document.links?.[0]?.url, 'https://t.me/public_profile')
  assert(result.diagnostics?.some(({ code, field }) => code === 'recovery-loss' && field === 'header.contacts.primary'))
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
  const conflicting = ':::header{phone="+7 900 000-00-00"}\n# Учебная студия\n\n::contacts{phone="+7 900 111-11-11"}\n:::'
  const alias = ':::header\nname: &name Учебная студия\ncontacts:\n  email: *name\n:::'
  for (const source of [conflicting, alias]) {
    const decoded = decodeModelDsl(source)
    assert(!decoded.ok)
    assert.equal(decoded.source, source)
  }
})
