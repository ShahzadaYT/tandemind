import { useRef, useState, type CSSProperties, type KeyboardEvent, type PointerEvent } from 'react'
import { SIDE_MAX, SIDE_MIN, type useSideWidth } from '@/hooks/use-side-width'

// A side bar the person can make wider or narrower: drag its edge, or use the
// arrow keys on it; a double click puts it back. The width is kept by useSideWidth.

const STEP = 16

/** Goes right after the bar it sizes, in the same row. */
export function SideHandle({ label, side: { width, save, usual } }: { label: string; side: ReturnType<typeof useSideWidth> }) {
  const from = useRef<{ x: number; width: number } | null>(null)
  const [dragging, setDragging] = useState(false)
  const dir = () => (document.documentElement.dir === 'rtl' ? -1 : 1)
  // Start from what is on screen: a small window may show less than the saved width.
  const shown = (e: { currentTarget: HTMLElement }) => (e.currentTarget.parentElement?.previousElementSibling as HTMLElement | null)?.offsetWidth || width
  const down = (e: PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return
    e.preventDefault()
    e.currentTarget.setPointerCapture(e.pointerId)
    from.current = { x: e.clientX, width: shown(e) }
    setDragging(true)
  }
  const move = (e: PointerEvent) => { if (from.current && e.clientX !== from.current.x) save(from.current.width + (e.clientX - from.current.x) * dir()) }
  const end = () => { from.current = null; setDragging(false) }
  const key = (e: KeyboardEvent<HTMLDivElement>) => {
    const by = e.key === 'ArrowRight' ? STEP : e.key === 'ArrowLeft' ? -STEP : 0
    if (!by) return
    e.preventDefault()
    save(shown(e) + by * dir())
  }
  return (
    <div className="relative hidden w-0 shrink-0 md:block">
      <div role="separator" aria-orientation="vertical" aria-label={label} aria-valuenow={width} aria-valuemin={SIDE_MIN} aria-valuemax={SIDE_MAX} tabIndex={0}
        title="Drag to resize. Double-click to reset."
        style={{ WebkitAppRegion: 'no-drag' } as CSSProperties}
        onPointerDown={down} onPointerMove={move} onPointerUp={end} onPointerCancel={end} onLostPointerCapture={end} onDoubleClick={() => save(usual)} onKeyDown={key}
        className={`absolute inset-y-0 -start-1 z-41 w-2 cursor-col-resize touch-none outline-none transition-colors focus-visible:bg-ring/50 ${dragging ? 'bg-ring/50' : 'hover:bg-ring/30'}`} />
    </div>
  )
}
