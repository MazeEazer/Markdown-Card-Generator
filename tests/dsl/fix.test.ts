import { expect, it } from 'vitest'
import { applyTextChange, fixChange } from '../../src/dsl/textEdit.ts'
import { validate } from '../../src/dsl/validate.ts'

it('точечная правка редактора закрывает шапку исторического ответа Markdown', () => {
  const text = '---\nname: Барбершоп\nphone: +7 999 123-45-67\n\n## О нас\nТекст\n'
  const diagnostic = validate(text).find((item) => item.code === 'unclosed-frontmatter')!
  expect(fixChange(diagnostic)).toMatchObject({ insert: '---\n' })
  const fixed = applyTextChange(text, fixChange(diagnostic))
  expect(fixed).toContain('---\n\n## О нас')
  expect(validate(fixed).filter(({ severity }) => severity === 'error')).toEqual([])
})
