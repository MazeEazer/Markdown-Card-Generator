// Настройка CodeMirror 6 для редактора DSL: базовые возможности, тема, подсветка, автодополнение, справка и линтер.
import { defaultKeymap, history, historyKeymap, indentWithTab } from '@codemirror/commands'
import { bracketMatching, indentOnInput } from '@codemirror/language'
import { lintGutter } from '@codemirror/lint'
import type { Extension } from '@codemirror/state'
import {
  drawSelection,
  EditorView,
  highlightActiveLine,
  highlightActiveLineGutter,
  keymap,
  lineNumbers,
  placeholder,
} from '@codemirror/view'
import { dslAutocomplete } from './complete'
import { dataUrlFolding } from './dataUrl'
import { type EditorLogger, editorEvents, NO_LOGGER } from './events'
import { dslHover } from './hover'
import { dslHighlighting } from './language'

/** Тёмная тема в цветах интерфейса (zinc из Tailwind), как у прежнего редактора. */
const darkTheme = EditorView.theme(
  {
    '&': {
      height: '100%',
      fontSize: '13px',
      color: '#e4e4e7',
      backgroundColor: '#09090b',
    },
    '&.cm-focused': { outline: 'none' },
    '.cm-scroller': {
      fontFamily: "'JetBrains Mono', monospace",
      lineHeight: '1.6',
      // Без лигатур JetBrains Mono: иначе «---» во frontmatter рисуется как « --»
      fontVariantLigatures: 'none',
    },
    '.cm-content': { padding: '16px 0', caretColor: '#e4e4e7' },
    '.cm-line': { padding: '0 16px 0 8px' },
    '.cm-gutters': {
      backgroundColor: '#09090b',
      color: '#52525b',
      border: 'none',
    },
    '.cm-activeLine': { backgroundColor: '#18181b' },
    '.cm-activeLineGutter': { backgroundColor: '#18181b', color: '#a1a1aa' },
    '.cm-cursor, .cm-dropCursor': { borderLeftColor: '#e4e4e7' },
    '&.cm-focused .cm-selectionBackground, .cm-selectionBackground, .cm-content ::selection': {
      backgroundColor: '#3730a3 !important',
    },
    '.cm-placeholder': { color: '#52525b' },
    // Подсказка с сообщением валидатора: шрифт интерфейса, а не моноширинный, и ограниченная ширина
    '.cm-tooltip': {
      backgroundColor: '#18181b',
      border: '1px solid #3f3f46',
      borderRadius: '6px',
      color: '#e4e4e7',
    },
    '.cm-tooltip-lint': { maxWidth: '420px' },
    '.cm-diagnostic': {
      fontFamily: 'system-ui, sans-serif',
      fontSize: '13px',
      lineHeight: '1.45',
      padding: '6px 10px 6px 8px',
      whiteSpace: 'normal',
    },
    // Кнопка автоисправления — в цвет основных кнопок интерфейса, отдельной строкой под сообщением
    '.cm-diagnosticAction': {
      display: 'block',
      margin: '6px 0 2px',
      padding: '3px 10px',
      borderRadius: '4px',
      backgroundColor: '#4f46e5',
      color: '#ffffff',
      font: 'inherit',
      cursor: 'pointer',
    },
    '.cm-diagnosticAction:hover': { backgroundColor: '#4338ca' },
    // Список автодополнения: значение моноширинным, пояснение шрифтом интерфейса
    '.cm-tooltip.cm-tooltip-autocomplete > ul': {
      fontFamily: "'JetBrains Mono', monospace",
      fontSize: '13px',
      maxHeight: '16em',
    },
    '.cm-tooltip.cm-tooltip-autocomplete > ul > li': { padding: '3px 10px', lineHeight: '1.5' },
    '.cm-tooltip.cm-tooltip-autocomplete > ul > li[aria-selected]': { backgroundColor: '#4f46e5', color: '#ffffff' },
    '.cm-completionDetail': {
      marginLeft: '12px',
      fontFamily: 'system-ui, sans-serif',
      fontStyle: 'normal',
      color: '#a1a1aa',
    },
    'li[aria-selected] .cm-completionDetail': { color: '#e0e7ff' },
    '.cm-completionMatchedText': { textDecoration: 'none', color: '#fde68a' },
    // Справка при наведении: описание блока или поля из схемы
    '.cm-dsl-hover': {
      maxWidth: '440px',
      padding: '8px 12px',
      fontFamily: 'system-ui, sans-serif',
      fontSize: '13px',
      lineHeight: '1.45',
    },
    '.cm-dsl-hover-title': { fontWeight: '600', color: '#a5b4fc', marginBottom: '4px' },
    '.cm-dsl-hover p': { margin: '4px 0 0' },
    '.cm-dsl-hover ul': { margin: '2px 0 0', paddingLeft: '16px', listStyle: 'disc', color: '#d4d4d8' },
    '.cm-dsl-hover code': { fontFamily: "'JetBrains Mono', monospace", color: '#7dd3fc' },
    'li[aria-selected] .cm-completionMatchedText': { color: '#ffffff' },
  },
  { dark: true },
)

/** Все расширения редактора; logger — журнал событий для эксперимента (по умолчанию ничего не пишет). */
export function baseExtensions(logger: EditorLogger = NO_LOGGER): Extension[] {
  return [
    lineNumbers(),
    highlightActiveLineGutter(),
    highlightActiveLine(),
    history(),
    drawSelection(),
    indentOnInput(),
    bracketMatching(),
    EditorView.lineWrapping,
    placeholder('Введите Markdown...'),
    keymap.of([...defaultKeymap, ...historyKeymap, indentWithTab]),
    darkTheme,
    dslHighlighting(),
    dslAutocomplete(),
    dslHover(),
    lintGutter(),
    dataUrlFolding(),
    editorEvents(logger),
  ]
}
