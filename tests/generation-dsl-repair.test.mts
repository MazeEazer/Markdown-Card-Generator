import assert from 'node:assert/strict'
import { test } from 'node:test'
import { parseDsl } from '../src/document/dsl.ts'
import { decodeModelDsl } from '../src/document/generation/decode.ts'
import { buildSystemPrompt, DSL_EXAMPLE } from '../src/document/generation/prompt.ts'
import { sectionSchema } from '../src/document/schema/document.ts'

const header = ':::header\nname: Учебная студия\n:::\n\n'

test('пример системного промпта разбирается и покрывает все типы секций', () => {
  const sectionTypes = sectionSchema.options.map(({ shape }) => shape.type.value)
  const { document } = parseDsl(DSL_EXAMPLE)
  assert.deepEqual(document.sections.map(({ type }) => type).sort(), sectionTypes.sort())
  const prompt = buildSystemPrompt()
  assert(prompt.includes(DSL_EXAMPLE))
  assert(!prompt.includes('"$schema"'))
  assert.match(prompt, /items: \[\{author\?: строка, text: строка/)
})

test('декодер модели сохраняет Markdown и дописывает только последнюю ограду', () => {
  const source = header + ':::text[О занятиях]\nДоступны **индивидуальные** занятия.'
  assert.throws(() => parseDsl(source))
  const result = decodeModelDsl(source, 'Учебная студия. Доступны индивидуальные занятия.', 'stop')
  assert(result.ok)
  assert.deepEqual(result.fixedCodes, ['dsl-close-last'])
  assert.deepEqual(result.document.sections, [
    { type: 'text', title: 'О занятиях', content: 'Доступны **индивидуальные** занятия.' },
  ])
  assert.equal(result.diagnostics[0].code, 'dsl-syntax')
  assert(!decodeModelDsl(source, 'Учебная студия', 'length').ok)
})

test('декодер преобразует подпись YAML-блока в title и сохраняет вложенные поля', () => {
  const source = header + ':::cards[Проекты]\nitems:\n  - title: Учебный проект\n    url: https://example.org\n:::\n\n' +
    ':::accordion[Вопросы]\n- title: Когда?\n  content: |-\n    В будни.\n    Напишите заранее.\n:::'
  assert.throws(() => parseDsl(source))
  const result = decodeModelDsl(source, 'Учебная студия', 'stop')
  assert(result.ok)
  assert.deepEqual(result.fixedCodes, ['dsl-yaml-label'])
  assert.deepEqual(result.document.sections, [
    { type: 'cards', title: 'Проекты', items: [{ title: 'Учебный проект', url: 'https://example.org' }] },
    { type: 'accordion', title: 'Вопросы', items: [{ title: 'Когда?', content: 'В будни.\nНапишите заранее.' }] },
  ])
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
    const decoded = decodeModelDsl(source, 'Учебная студия', 'stop')
    assert(!decoded.ok, body)
    assert.equal(decoded.source, source)
  }
})

test('конфликт двух телефонов и псевдоним YAML остаются ошибками декодирования', () => {
  const conflicting = ':::header\nname: Учебная студия\nphone: +7 900 000-00-00\ncontacts:\n  phone: +7 900 111-11-11\n:::'
  const alias = ':::header\nname: &name Учебная студия\ncontacts:\n  email: *name\n:::'
  for (const source of [conflicting, alias]) {
    const decoded = decodeModelDsl(source, 'Учебная студия')
    assert(!decoded.ok)
    assert.equal(decoded.source, source)
  }
})
