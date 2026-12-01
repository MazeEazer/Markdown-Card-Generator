// Подсветка синтаксиса DSL: построчный разбор (StreamLanguage) по тем же правилам, что и парсер в src/dsl/.
import { HighlightStyle, StreamLanguage, type StreamParser, syntaxHighlighting } from '@codemirror/language'
import type { Text } from '@codemirror/state'
import { tags } from '@lezer/highlight'
import { FENCE_CLOSE, FENCE_OPEN } from '../dsl/parser'

interface LineState {
  zone: 'start' | 'frontmatter' | 'body'
  block: string | null
}

interface DslState extends LineState {
  next: 'blockName' | 'colon' | 'value' | null
}

const DELIMITER = /^---\r?$/
const startState = (): LineState => ({ zone: 'start', block: null })

// Переход на новой строке общий для подсветки, подсказок и вставки.
export function advanceLine(line: string, state: LineState) {
  if (state.zone === 'start') {
    state.zone = DELIMITER.test(line) ? 'frontmatter' : 'body'
    if (state.zone === 'frontmatter') return 'delimiter'
  }
  if (state.zone === 'frontmatter') {
    if (!DELIMITER.test(line)) return
    state.zone = 'body'
    return 'delimiter'
  }
  if (state.block !== null) {
    if (!FENCE_CLOSE.test(line)) return
    state.block = null
    return 'delimiter'
  }
  const fence = line.match(FENCE_OPEN)
  if (fence) {
    state.block = fence[1]
    return 'block'
  }
}

export function stateBeforeLine(doc: Text, lineNumber: number) {
  const state = startState()
  for (const line of doc.iterLines(1, lineNumber)) advanceLine(line, state)
  return state
}

const HEADING = /^##(?:\s.*)?$/
/** Ключ поля: латиница перед двоеточием — как FIELD_LINE в src/dsl/sections.ts; во frontmatter допускается отступ */
const KEY = /^\s*[A-Za-z][\w-]*(?=\s*:)/
const NUMBER = /^\d[\d\s]*$/
const QUOTED = /^(["']).*\1\s*$/

/** Значение поля: число, строка в кавычках или обычный текст до конца строки. */
function value(stream: Parameters<StreamParser<DslState>['token']>[0]): string | null {
  if (stream.match(NUMBER)) return 'number'
  if (stream.match(QUOTED)) return 'string'
  stream.skipToEnd()
  return null
}

export const dslStreamParser: StreamParser<DslState> = {
  name: 'md-card-dsl',
  startState: () => ({ ...startState(), next: null }),
  copyState: (state) => ({ ...state }),
  blankLine: (state) => { advanceLine('', state) },

  token(stream, state) {
    if (stream.sol()) {
      state.next = null
      const boundary = advanceLine(stream.string, state)
      if (boundary === 'delimiter') {
        stream.skipToEnd()
        return 'meta'
      }
      if (boundary === 'block') {
        stream.match(':::')
        state.next = 'blockName'
        return 'meta'
      }
      if (state.zone === 'frontmatter' && stream.match(/^\s*#.*/)) return 'comment'
      if (state.zone === 'body' && state.block === null && stream.match(HEADING)) return 'heading'
      // Внутри :::code — чужой код, поля не подсвечиваем
      if ((state.zone === 'frontmatter' || (state.block !== null && state.block !== 'code')) && stream.match(KEY)) {
        state.next = 'colon'
        return 'propertyName'
      }
      stream.skipToEnd()
      return state.block === 'code' ? 'monospace' : null
    }

    switch (state.next) {
      case 'blockName':
        stream.eatSpace()
        stream.match(/^[A-Za-z][\w-]*/)
        state.next = null
        return 'keyword'
      case 'colon':
        stream.eatSpace()
        stream.eat(':')
        state.next = 'value'
        return 'punctuation'
      case 'value':
        if (stream.eatSpace()) return null
        state.next = null
        return value(stream)
      default:
        stream.skipToEnd()
        return null
    }
  },
}

/** Цвета на тёмном фоне редактора (палитра Tailwind). */
const dslHighlightStyle = HighlightStyle.define([
  { tag: tags.meta, color: '#71717a' },
  { tag: tags.keyword, color: '#a5b4fc', fontWeight: '600' },
  { tag: tags.propertyName, color: '#7dd3fc' },
  { tag: tags.punctuation, color: '#71717a' },
  { tag: tags.heading, color: '#fde68a', fontWeight: '600' },
  { tag: tags.string, color: '#6ee7b7' },
  { tag: tags.number, color: '#fdba74' },
  { tag: tags.comment, color: '#71717a', fontStyle: 'italic' },
  { tag: tags.monospace, color: '#d4d4d8' },
])

export const dslHighlighting = [StreamLanguage.define(dslStreamParser), syntaxHighlighting(dslHighlightStyle)]
