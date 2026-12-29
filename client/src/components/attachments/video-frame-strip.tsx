import { ChatImage } from '@/components/playground/chat-image'
import type { LightboxItem } from './image-lightbox'

/** A row of small pictures: the frames of a video, or every picture of a message. */
export function VideoFrameStrip({ items, active, onPick }: { items: LightboxItem[]; active?: number; onPick: (i: number) => void }) {
  return (
    <div className="flex gap-1.5 overflow-x-auto p-1">
      {items.map((item, i) => (
        <button key={i} type="button" aria-label={`Show ${item.label}`} aria-current={i === active || undefined} title={item.label} onClick={() => onPick(i)}
          className="shrink-0 overflow-hidden rounded-md ring-offset-2 ring-offset-card focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring aria-current:ring-2 aria-current:ring-primary">
          <ChatImage src={item.src} className="h-12 w-20 object-cover" />
        </button>
      ))}
    </div>
  )
}
