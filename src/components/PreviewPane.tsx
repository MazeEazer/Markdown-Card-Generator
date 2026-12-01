import type { MouseEvent } from 'react'
import type { CardData, ResolvedTheme } from '../types/card'
import { Site } from '../themes/Site'
import { DropZone } from './DropZone'

interface PreviewPaneProps {
  data: CardData
  resolved: ResolvedTheme
  onImageUpload?: (dataUrl: string) => void
  targets?: { header: number; sections: number[] } | null
  onLocate?: (offset: number) => void
}

export function PreviewPane({ data, resolved, onImageUpload, targets, onLocate }: PreviewPaneProps) {
  function locate(event: MouseEvent<HTMLDivElement>) {
    if (!targets || !onLocate || !(event.target instanceof Element)) return
    const element = event.target
    if (element.closest('a, button, summary, input, iframe')) return

    const root = event.currentTarget
    const section = element.closest('section')
    const header = element.closest('header')
    const offset = section && root.contains(section)
      ? targets.sections[Array.from(root.querySelectorAll('section')).indexOf(section)]
      : header && root.contains(header) ? targets.header : undefined
    if (offset !== undefined) onLocate(offset)
  }

  const preview = (
    <div
      id="card-preview"
      data-card-content="true"
      className={targets ? 'preview-locate' : undefined}
      onClick={targets ? locate : undefined}
    >
      <Site data={data} resolved={resolved} />
    </div>
  )

  return (
    <div className="h-full overflow-hidden bg-zinc-200 dark:bg-zinc-900">
      <div className="px-4 py-2 border-b border-zinc-300 dark:border-zinc-700 text-xs text-zinc-500 font-mono flex items-center justify-between">
        <span>preview · {resolved.theme}</span>
        <span className="hidden sm:inline" style={{ color: resolved.colors.accent }}>
          {resolved.colors.accent}
        </span>
      </div>
      <div className="h-[calc(100%-33px)] overflow-auto">
        {onImageUpload ? <DropZone onImage={onImageUpload}>{preview}</DropZone> : preview}
      </div>
    </div>
  )
}
