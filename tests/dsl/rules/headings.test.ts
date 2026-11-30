import { describe, expect, it } from 'vitest'
import { parseCardMarkdown } from '../../../src/lib/parser.ts'
import { doc, findAll, findOne, fixAndRecheck, underlined } from '../../helpers/ruleAssertions.ts'

describe('heading-no-space', () => {
  it('##Цены — исправление добавляет пробел', () => {
    const text = doc('', '## О себе\nТекст\n##Цены\n1500')
    const d = findOne(text, 'heading-no-space')
    expect(underlined(text, d)).toBe('##Цены')
    const fixed = fixAndRecheck(text, d)
    expect(parseCardMarkdown(fixed).data!.sections.map((s) => s.title)).toEqual(['О себе', 'Цены'])
  })

  it('### и строки внутри блоков не трогаем', () => {
    expect(findAll(doc('', '### Подзаголовок\n:::code\n##x\n:::'), 'heading-no-space')).toEqual([])
  })
})

it('заголовки CRLF распознаются с исходными координатами', () => {
  const text = '---\r\nname: Анна\r\n---\r\n## О себе\r\nТекст\r\n## Цены\r\n1500\r\n##Без пробела'
  expect(parseCardMarkdown(text).data!.sections.map((s) => s.title)).toEqual(['О себе', 'Цены'])
  expect(underlined(text, findOne(text, 'heading-no-space'))).toBe('##Без пробела')
})
