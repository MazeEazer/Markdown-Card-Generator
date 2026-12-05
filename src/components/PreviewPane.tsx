import type { ResolvedTheme } from '../lib/themeEngine'
import type { DocumentJson } from '../document/schema/document'
import { Site } from '../themes/Site'
import { DropZone } from './DropZone'

interface PreviewPaneProps {
  data: DocumentJson
  resolved: ResolvedTheme
  onImageUpload?: (dataUrl: string) => void
}

export function PreviewPane({ data, resolved, onImageUpload }: PreviewPaneProps) {
  const preview = (
    <div
      id="card-preview"
      data-card-content="true"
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
