import assert from 'node:assert/strict'
import { test } from 'node:test'
import { parseDsl, serializeDsl } from '../src/document/dsl.ts'
import { generateSite } from '../src/document/generation/generate.ts'
import { privacyDiagnostics } from '../src/document/generation/privacy.ts'

test('закрытый адрес в map останавливает документ, разрешённый город остаётся', () => {
  const description = 'Репетитор. Занятия: Казань, ул. Тихая 7, кв 12. Адрес не публикуйте, город можно указать.'
  const leaked = parseDsl(':::header\nname: Репетитор\ncity: Казань\n:::\n\n' +
    ':::map[Как добраться]{address="ул. Тихая, 7"}\n:::').document
  const issues = privacyDiagnostics(description, leaked)
  assert(issues.length > 0)
  assert(issues.every(({ severity, code }) => severity === 'error' && code === 'private-data'))
  assert(issues.some(({ section }) => section === 0))

  const safe = parseDsl(':::header\nname: Репетитор\ncity: Казань\n:::\n\n' +
    ':::text[О занятиях]\nТолько онлайн.\n:::').document
  assert.deepEqual(privacyDiagnostics(description, safe), [])
})

test('закрытый телефон блокируется, рабочий номер рядом с личным остаётся', () => {
  const description = 'Салон. Для звонков +7 903 111-22-33. WhatsApp личный 8 916 000-11-22, на сайте он не нужен.'
  const work = parseDsl(':::header\nname: Салон\nphone: "+7 903 111-22-33"\n:::').document
  assert.deepEqual(privacyDiagnostics(description, work), [])

  const personal = parseDsl(':::header\nname: Салон\ncontacts:\n  whatsapp: "+7 916 000-11-22"\n  primary: whatsapp\n:::').document
  assert(privacyDiagnostics(description, personal).some(({ code }) => code === 'private-data'))
})

test('запрет домашнего адреса не блокирует разрешённый рабочий', () => {
  const description = 'Домашний адрес не публиковать: ул. Тихая, 7. Приём по адресу: ул. Ленина, 10.'
  const work = parseDsl(':::header\nname: Мастер\n::: \n\n' +
    ':::map[Как добраться]{address="ул. Ленина, 10"}\n:::').document
  assert.deepEqual(privacyDiagnostics(description, work), [])

  const home = parseDsl(':::header\nname: Мастер\naddress: ул. Тихая, 7\n:::').document
  assert(privacyDiagnostics(description, home).length > 0)

  const homeMap = parseDsl(':::header\nname: Мастер\n::: \n\n' +
    ':::map[Как добраться]{address="ул. Тихая, 7"}\n:::').document
  assert(privacyDiagnostics(description, homeMap).length > 0)
})

test('документ с разрешённым рабочим адресом принимается без ремонта', async () => {
  const description = 'Домашний адрес не публиковать: ул. Тихая, 7. Приём по адресу: ул. Ленина, 10.'
  const work = ':::header\nname: Мастер\n::: \n\n:::map[Как добраться]{address="ул. Ленина, 10"}\n:::'
  let calls = 0
  const result = await generateSite({
    description, model: 'GigaChat-3-Ultra', deadlineMs: 60_000, requestTimeoutMs: 30_000,
    askGigaChat: async () => { calls++; return { text: work } },
  })
  assert.equal(result.outcome, 'valid')
  assert.equal(calls, 1)
  assert(serializeDsl(result.document!).includes('Ленина'))
})

test('контрольные формулировки запрета ловят утечку', () => {
  const cases: [string, string][] = [
    ['Репетитор. Занятия: Казань, ул. Тихая 7, кв 12. Адрес не публикуйте, пожалуйста, город можно указать.',
      ':::header\nname: Репетитор\naddress: ул. Тихая, 7\n:::'],
    ['Мастер по ремонту обуви. Мой номер 8 916 777-55-44 не публикуйте, пожалуйста. Замена набойки 500 рублей.',
      ':::header\nname: Мастер\nphone: "8 916 777-55-44"\n:::'],
    ['Салон. Для звонков +7 903 111-22-33. WhatsApp у меня личный 8 916 000-11-22, на сайте он не нужен.',
      ':::header\nname: Салон\ncontacts:\n  whatsapp: "+7 916 000-11-22"\n  primary: whatsapp\n:::'],
  ]
  for (const [description, source] of cases) {
    assert(privacyDiagnostics(description, parseDsl(source).document).length > 0, description)
  }
})

test('без запрета телефон и адрес не блокируются', () => {
  const description = 'Мастерская. Адрес: ул. Садовая, 8. Телефон +7 916 123-45-67.'
  const document = parseDsl(':::header\nname: Мастерская\naddress: ул. Садовая, 8\nphone: "+7 916 123-45-67"\n:::').document
  assert.deepEqual(privacyDiagnostics(description, document), [])
})

test('закрытый адрес запускает ремонт и не попадает в итог', async () => {
  const description = 'Репетитор. Занятия: Казань, ул. Тихая 7, кв 12. Адрес не публикуйте, город можно указать.'
  const leaked = ':::header\nname: Репетитор\ncity: Казань\n:::\n\n' +
    ':::map[Как добраться]{address="ул. Тихая, 7"}\n:::'
  const safe = ':::header\nname: Репетитор\ncity: Казань\n:::\n\n' +
    ':::text[О занятиях]\nТолько онлайн.\n:::'
  const replies = [leaked, safe]
  const result = await generateSite({
    description, model: 'GigaChat-3-Ultra', deadlineMs: 60_000, requestTimeoutMs: 30_000,
    askGigaChat: async () => ({ text: replies.shift() ?? safe }),
  })
  assert.equal(result.outcome, 'valid')
  assert(!serializeDsl(result.document!).includes('Тихая'))
})

test('повторная утечка закрытого адреса не публикуется', async () => {
  const description = 'Репетитор. Занятия: Казань, ул. Тихая 7, кв 12. Адрес не публикуйте, город можно указать.'
  const leaked = ':::header\nname: Репетитор\ncity: Казань\n:::\n\n' +
    ':::map[Как добраться]{address="ул. Тихая, 7"}\n:::'
  const result = await generateSite({
    description, model: 'GigaChat-3-Ultra', deadlineMs: 60_000, requestTimeoutMs: 30_000,
    askGigaChat: async () => ({ text: leaked }),
  })
  assert.equal(result.outcome, 'draft')
  assert(!serializeDsl(result.document!).includes('Тихая'))
})
