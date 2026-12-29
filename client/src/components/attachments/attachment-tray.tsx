import { Loader2, X } from 'lucide-react'
import { ChatImage } from '@/components/playground/chat-image'
import { describeFile, formatTokens, imageRefs, toMessageFile, type Staged } from '@/lib/chat-files'
import { FileIcon } from './file-icon'

/** Files waiting to be sent, and how full the model's memory gets with them. */
export function AttachmentTray({ files, onRemove, used, context }: { files: Staged[]; onRemove: (id: string) => void; used: number; context?: number }) {
  if (files.length === 0) return null
  const full = context ? used / context : 0
  return (
    <div className="flex flex-col gap-1.5 border-b border-[var(--composer-border)] p-2.5">
      <ul className="flex gap-2 overflow-x-auto pb-1" aria-label="Files to send">
        {files.map(f => {
          const picture = f.file ? imageRefs(f.file)[0] : f.preview
          return (
            <li key={f.id} className="rise relative flex w-56 shrink-0 items-center gap-2.5 rounded-xl border bg-background p-1.5 pe-9" aria-busy={!f.file}>
              {picture
                ? <ChatImage src={picture} className="size-12 shrink-0 rounded-lg object-cover" />
                : <span className="grid size-12 shrink-0 place-items-center rounded-lg bg-muted text-muted-foreground">{f.file ? <FileIcon kind={f.file.kind} className="size-5" /> : <Loader2 className="size-5 animate-spin motion-reduce:animate-none" aria-hidden />}</span>}
              <span className="min-w-0">
                <span className="block truncate text-xs font-medium" title={f.name}>{f.name}</span>
                <span className="block truncate text-xs text-muted-foreground tabular-nums">{f.file ? describeFile(toMessageFile(f.file)) : 'Reading…'}</span>
              </span>
              <button type="button" aria-label={`Remove ${f.name}`} onClick={() => onRemove(f.id)} className="absolute end-1.5 top-1/2 grid size-7 -translate-y-1/2 place-items-center rounded-md text-muted-foreground hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
                <X className="size-4" />
              </button>
            </li>
          )
        })}
      </ul>
      <p className={`self-end text-xs tabular-nums ${full > 0.9 ? 'text-amber-700 dark:text-amber-400' : 'text-muted-foreground'}`} title="How much of what the model can read at once this chat uses">
        {context ? `${formatTokens(used)} / ${Math.round(context / 1024)}k ctx` : `~${formatTokens(used)} tokens`}
        {full > 1 && ': too long, the start will be cut'}
      </p>
    </div>
  )
}
