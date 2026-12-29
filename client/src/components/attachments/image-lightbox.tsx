import { useState } from 'react'
import { ChevronLeft, ChevronRight, X } from 'lucide-react'
import { ChatImage } from '@/components/playground/chat-image'
import { Dialog, DialogClose, DialogPopup, DialogTitle } from '@/components/ui/dialog'
import { VideoFrameStrip } from './video-frame-strip'

export interface LightboxItem { src: string; label: string }

const ROUND = 'grid size-10 shrink-0 place-items-center rounded-full bg-muted text-foreground hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-40'

/** One picture at full size, with the arrow keys for the others. */
export function ImageLightbox({ items, start, onClose }: { items: LightboxItem[]; start: number; onClose: () => void }) {
  const [at, setAt] = useState(start)
  const go = (n: number) => setAt(Math.min(items.length - 1, Math.max(0, n)))
  return (
    <Dialog open onOpenChange={open => { if (!open) onClose() }}>
      <DialogPopup maxWidth="max-w-6xl" className="flex max-h-[92vh] flex-col gap-3 p-4" onKeyDown={e => {
        if (e.key === 'ArrowLeft') go(at - 1)
        if (e.key === 'ArrowRight') go(at + 1)
      }}>
        <div className="flex items-center gap-3">
          <DialogTitle className="min-w-0 flex-1 truncate text-sm">{items[at].label}</DialogTitle>
          {items.length > 1 && <span className="text-xs text-muted-foreground tabular-nums">{at + 1} of {items.length}</span>}
          <DialogClose className={ROUND} aria-label="Close"><X className="size-4" /></DialogClose>
        </div>
        <div className="flex min-h-0 flex-1 items-center gap-2">
          {items.length > 1 && <button type="button" className={ROUND} aria-label="Previous picture" disabled={at === 0} onClick={() => go(at - 1)}><ChevronLeft className="size-5" /></button>}
          <div className="grid min-h-0 min-w-0 flex-1 place-items-center"><ChatImage src={items[at].src} className="max-h-[68vh] min-h-32 min-w-32 max-w-full rounded-lg object-contain" /></div>
          {items.length > 1 && <button type="button" className={ROUND} aria-label="Next picture" disabled={at === items.length - 1} onClick={() => go(at + 1)}><ChevronRight className="size-5" /></button>}
        </div>
        {items.length > 1 && <VideoFrameStrip items={items} active={at} onPick={go} />}
      </DialogPopup>
    </Dialog>
  )
}
