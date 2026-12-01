import { history, undo } from '@codemirror/commands'
import { EditorSelection, EditorState, type Transaction, type TransactionSpec } from '@codemirror/state'
import { describe, expect, it } from 'vitest'
import { exportHtml } from '../../src/lib/exportHtml'
import { parseCardMarkdown } from '../../src/lib/parser'
import { resolveTheme } from '../../src/lib/themeEngine'
import { frontmatterEdit } from '../../src/editor/imageDrop'

const TEXT = '---\nname: Барбершоп\nphone: +7 900 000-00-00\n---\n\n## О нас\nСтрижём.\n'
const PHOTO = 'data:image/jpeg;base64,/9j/4AAQ'

/** Состояние без EditorView: команды CodeMirror работают с { state, dispatch }. */
function editor(doc: string, cursor: number) {
  let state = EditorState.create({ doc, selection: EditorSelection.cursor(cursor), extensions: [history()] })
  const dispatch = (tr: Transaction) => {
    state = tr.state
  }
  return { get state() { return state }, dispatch, apply: (spec: TransactionSpec) => dispatch(state.update(spec)) }
}

describe('frontmatterEdit: фото в шапку одной транзакцией', () => {
  it('курсор в тексте раздела остаётся на том же слове', () => {
    const at = TEXT.indexOf('Стрижём')
    const view = editor(TEXT, at)
    view.apply(frontmatterEdit(TEXT, 'avatar', PHOTO))
    expect(view.state.doc.toString()).toContain(`name: Барбершоп\navatar: ${PHOTO}\n`)
    const cursor = view.state.selection.main.head
    expect(view.state.doc.sliceString(cursor, cursor + 7)).toBe('Стрижём')
  })

  it('отменяется одним Cmd+Z и не склеивается с набором до неё', () => {
    const view = editor(TEXT, TEXT.length)
    view.apply({ changes: { from: TEXT.length, insert: 'Ещё текст.' }, userEvent: 'input.type' })
    const typed = view.state.doc.toString()
    view.apply(frontmatterEdit(typed, 'avatar', PHOTO))
    expect(undo(view)).toBe(true)
    expect(view.state.doc.toString()).toBe(typed)
    expect(undo(view)).toBe(true)
    expect(view.state.doc.toString()).toBe(TEXT)
  })

  it('замена существующего avatar — тоже один шаг отмены', () => {
    const withOld = TEXT.replace('phone:', 'avatar: https://example.ru/old.png\nphone:')
    const view = editor(withOld, 0)
    view.apply(frontmatterEdit(withOld, 'avatar', PHOTO))
    expect(view.state.doc.toString().match(/^avatar:/gm)).toHaveLength(1)
    undo(view)
    expect(view.state.doc.toString()).toBe(withOld)
  })
})

it('акцент из Markdown сохраняется при повторном открытии и экспорте четырёх тем, undo восстанавливает исходный', () => {
  const original = TEXT.replace('phone:', 'accent: "#16834b"\nphone:')
  const view = editor(original, 0)
  view.apply(frontmatterEdit(original, 'accent', '"#7c3aed"'))
  const saved = view.state.doc.toString()
  expect(saved.match(/^accent:/gm)).toHaveLength(1)

  const reopened = parseCardMarkdown(saved).data!
  expect(reopened.accent).toBe('#7c3aed')
  for (const theme of ['glass', 'minimal', 'noir', 'vercel'] as const) {
    const resolved = resolveTheme(reopened, theme)
    const expected = theme === 'vercel' ? '#ffffff' : '#7c3aed'
    expect(resolved.colors.accent).toBe(expected)
    expect(exportHtml(reopened, resolved).html).toContain(`--accent: ${expected}`)
  }

  expect(undo(view)).toBe(true)
  expect(view.state.doc.toString()).toBe(original)
})
