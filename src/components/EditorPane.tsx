import { type Ref, useCallback, useEffect, useImperativeHandle, useRef, useState } from 'react'
import { setDiagnostics } from '@codemirror/lint'
import { EditorState, Transaction } from '@codemirror/state'
import { EditorView } from '@codemirror/view'
import type { Diagnostic } from '../dsl/types'
import { frontmatterEdit, imageDrop } from '../editor/imageDrop'
import type { Insertion } from '../editor/insertBlock'
import { applyFixInView, toEditorDiagnostics } from '../editor/lint'
import { baseExtensions } from '../editor/setup'
import { createEditorLogger } from '../lib/editorEvents'
import { compressImage } from '../lib/imageCompress'
import { AddBlockDialog } from './AddBlockDialog'
import { ProblemsPanel } from './ProblemsPanel'

export interface EditorHandle {
  jumpTo: (offset: number) => void
  setFrontmatterField: (field: 'avatar' | 'accent', value: string) => void
}

interface EditorPaneProps {
  value: string
  checkedText: string
  diagnostics: Diagnostic[]
  onChange: (value: string) => void
  ref?: Ref<EditorHandle>
  /** Открытый сайт — к нему привязываются события журнала */
  siteId: string
}

export function EditorPane({ value, onChange, ref, siteId, checkedText, diagnostics }: EditorPaneProps) {
  const containerRef = useRef<HTMLDivElement>(null)
  const viewRef = useRef<EditorView | null>(null)
  // Журнал событий для эксперимента: один на открытый редактор; выключен — ничего не пишет
  const [logger] = useState(() => createEditorLogger(siteId))
  // Текст заменили снаружи — следующий список ошибок станет новой точкой отсчёта, а не «появившимися ошибками»
  const externalChange = useRef(false)
  // Слушатель CodeMirror создаётся один раз, поэтому свежий onChange берём из ref
  const onChangeRef = useRef(onChange)
  onChangeRef.current = onChange

  // Редактор создаётся один раз; дальше он сам хранит текст, историю отмен и курсор
  useEffect(() => {
    const view = new EditorView({
      parent: containerRef.current!,
      state: EditorState.create({
        doc: value,
        extensions: [
          baseExtensions(logger),
          // Фото бросили прямо в редактор — сжимаем и пишем в avatar шапки, как при броске на превью
          imageDrop((file) => {
            compressImage(file)
              .then((dataUrl) => setFrontmatterField('avatar', dataUrl))
              .catch((err) => console.error('Не удалось обработать фото:', err))
          }),
          EditorView.updateListener.of((update) => {
            if (update.docChanged && !update.transactions.some((tr) => tr.isUserEvent('input.external'))) {
              onChangeRef.current(update.state.doc.toString())
            }
          }),
        ],
      }),
    })
    viewRef.current = view
    // Уход со страницы или из редактора — отправляем накопленные события
    if (logger) window.addEventListener('pagehide', logger.flush)
    return () => {
      if (logger) {
        window.removeEventListener('pagehide', logger.flush)
        logger.flush()
      }
      view.destroy()
      viewRef.current = null
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- начальный текст нужен только при создании
  }, [])

  // Загрузка примера заменяет текст без обратной отправки в React.
  useEffect(() => {
    const view = viewRef.current
    if (!view) return
    const current = view.state.doc.toString()
    if (current !== value) {
      externalChange.current = Boolean(logger)
      view.dispatch({
        changes: { from: 0, to: current.length, insert: value },
        annotations: Transaction.addToHistory.of(false),
        userEvent: 'input.external',
      })
    }
  }, [value, logger])

  useEffect(() => {
    const view = viewRef.current
    if (!view || view.state.doc.toString() !== checkedText) return
    view.dispatch(setDiagnostics(view.state, toEditorDiagnostics(diagnostics, view.state.doc)))

    logger?.diagnostics(diagnostics, externalChange.current)
    externalChange.current = false
  }, [checkedText, diagnostics, logger])

  const jumpToOffset = useCallback((offset: number) => {
    const view = viewRef.current
    if (!view) return
    const anchor = Math.min(Math.max(offset, 0), view.state.doc.length)
    // Строку ставим в середину экрана, а не к краю: так видно и её, и что вокруг
    view.dispatch({ selection: { anchor }, effects: EditorView.scrollIntoView(anchor, { y: 'center' }) })
    view.focus()
  }, [])

  const setFrontmatterField: EditorHandle['setFrontmatterField'] = useCallback((field, value) => {
    const view = viewRef.current
    if (!view) return
    view.dispatch(frontmatterEdit(view.state.doc.toString(), field, value))
  }, [])

  useImperativeHandle(ref, () => ({ jumpTo: jumpToOffset, setFrontmatterField }), [jumpToOffset, setFrontmatterField])

  const jumpTo = useCallback((diagnostic: Diagnostic) => jumpToOffset(diagnostic.from), [jumpToOffset])

  const fix = useCallback(
    (diagnostic: Diagnostic) => {
      const view = viewRef.current
      if (!view) return
      applyFixInView(view, diagnostic, view.state.doc.toString() !== checkedText, diagnostic.from, 'panel')
      view.focus()
    },
    [checkedText],
  )

  const [addBlockAt, setAddBlockAt] = useState<number | null>(null)

  function openAddBlock() {
    const view = viewRef.current
    if (view) setAddBlockAt(view.state.selection.main.head)
  }

  function insert({ from, insert, blockStart }: Insertion, name: string) {
    const view = viewRef.current
    if (!view || view.state.doc.toString() !== value) return
    view.dispatch({ changes: { from, insert }, selection: { anchor: blockStart }, scrollIntoView: true, userEvent: 'input.block' })
    logger?.log('block_inserted', name)
    setAddBlockAt(null)
    view.focus()
  }

  return (
    <div className="h-full flex flex-col min-h-0 bg-zinc-950">
      <div className="shrink-0 flex items-center gap-2 px-4 py-1.5 border-b border-zinc-800 text-xs text-zinc-500 font-mono">
        markdown
        <button
          type="button"
          onClick={openAddBlock}
          className="ml-auto px-2.5 py-1 rounded font-sans text-xs text-zinc-200 bg-zinc-800 hover:bg-zinc-700 transition-colors"
        >
          + Блок
        </button>
      </div>
      <div ref={containerRef} className="flex-1 min-h-0" />
      <ProblemsPanel text={checkedText} diagnostics={diagnostics} onJump={jumpTo} onFix={fix} />
      {addBlockAt !== null && (
        <AddBlockDialog
          text={value}
          pos={Math.min(addBlockAt, value.length)}
          onInsert={insert}
          onClose={() => {
            setAddBlockAt(null)
            viewRef.current?.focus()
          }}
        />
      )}
    </div>
  )
}
