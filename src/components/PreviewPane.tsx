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
    <div className="editor-scroll h-full overflow-auto bg-zinc-200 dark:bg-zinc-900">
      {onImageUpload ? <DropZone onImage={onImageUpload}>{preview}</DropZone> : preview}
    </div>
  )
}
