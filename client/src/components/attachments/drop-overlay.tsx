import { useEffect, useRef, useState } from 'react'
import { Paperclip } from 'lucide-react'

/** Files may be dropped anywhere on the window. */
export function DropOverlay({ onFiles }: { onFiles: (files: File[]) => void }) {
  const [over, setOver] = useState(false)
  const latest = useRef(onFiles)
  useEffect(() => { latest.current = onFiles })
  useEffect(() => {
    let depth = 0
    const files = (e: DragEvent) => !!e.dataTransfer?.types.includes('Files')
    const enter = (e: DragEvent) => { if (files(e)) { depth++; setOver(true) } }
    const leave = (e: DragEvent) => { if (files(e) && --depth <= 0) { depth = 0; setOver(false) } }
    const hover = (e: DragEvent) => { if (files(e)) e.preventDefault() }
    const drop = (e: DragEvent) => {
      if (!files(e)) return
      e.preventDefault()
      depth = 0
      setOver(false)
      latest.current([...e.dataTransfer!.files])
    }
    const all = { dragenter: enter, dragleave: leave, dragover: hover, drop } as const
    for (const [k, f] of Object.entries(all)) window.addEventListener(k as 'drop', f)
    return () => { for (const [k, f] of Object.entries(all)) window.removeEventListener(k as 'drop', f) }
  }, [])
  if (!over) return null
  return (
    <div className="pointer-events-none fixed inset-3 z-50 grid place-items-center rounded-3xl border-2 border-dashed border-primary bg-background/90">
      <div className="text-center">
        <span className="mx-auto grid size-14 place-items-center rounded-2xl bg-primary/15 text-primary"><Paperclip className="size-7" aria-hidden /></span>
        <p className="mt-4 text-lg font-semibold">Drop to add to your message</p>
        <p className="mt-1 text-sm text-muted-foreground">Photos, videos, PDFs, documents, code or sound</p>
      </div>
    </div>
  )
}
