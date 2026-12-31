import { useEffect, useState } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { Cpu } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { useEngine, type CardHolder } from '@/hooks/use-chat-models'
import { apiFetch } from '@/lib/api'
import { cardTime } from '@/lib/card-time'
import { modelTitle } from '@/lib/model-title'
import { toast } from '@/lib/toast'

// A model takes 5 to 30 seconds to load. Without this the app looks frozen, on any page.
// The bar is timed against how long this model took last time; with no history it just moves.

/** Lets the model load next to the program that has the card. Shown on the engine card in the sidebar. */
export function UseCardNow() {
  const qc = useQueryClient()
  const [busy, setBusy] = useState(false)
  const now = () => {
    setBusy(true)
    apiFetch('/api/engine/card', { method: 'POST', body: JSON.stringify({ now: true }) })
      .catch(err => toast.error((err as Error).message))
      .finally(() => { setBusy(false); void qc.invalidateQueries({ queryKey: ['engine-chip'] }) })
  }
  return <Button size="xs" variant="outline" disabled={busy} title="Load your model now. Both will be slower." onClick={now}>Use it now</Button>
}

/** A question or a job waits for another program that works on the graphics card. */
function WaitingForCard({ card }: { card: CardHolder }) {
  return (
    <div role="status" className="pointer-events-none fixed inset-x-0 top-3 z-50 flex justify-center px-4">
      <div className="flex w-full max-w-sm items-center gap-2.5 rounded-xl border bg-card p-3 shadow-lg">
        <span className="grid size-8 shrink-0 place-items-center rounded-lg bg-amber-500/10 text-amber-600"><Cpu className="size-4" aria-hidden /></span>
        <span className="min-w-0 flex-1">
          <span className="block truncate text-xs font-medium">Waiting for {card.asked ? 'a render' : card.by} to finish</span>
          <span className="block text-xs text-muted-foreground tabular-nums">{cardTime(card)}. Goes on by itself.</span>
        </span>
      </div>
    </div>
  )
}

const NOTICE_MS = 6000

export function LoadingModel() {
  const s = useEngine()?.state
  // Told once for each program that takes the card, then it goes away: the sidebar keeps showing it.
  const waitsSince = s?.card && s.card.waiting > 0 ? s.card.since : null
  const [told, setTold] = useState<number | null>(null)
  useEffect(() => {
    if (waitsSince === null) return
    const id = setTimeout(() => setTold(waitsSince), NOTICE_MS)
    return () => clearTimeout(id)
  }, [waitsSince])
  const loading = s?.status === 'loading'
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    if (!loading) return
    setNow(Date.now())
    const id = setInterval(() => setNow(Date.now()), 500)
    return () => clearInterval(id)
  }, [loading])
  if (s?.card && waitsSince !== null && waitsSince !== told) return <WaitingForCard card={s.card} />
  if (!loading || !s) return null
  const secs = s.startedAt ? Math.max(0, Math.round((now - s.startedAt) / 1000)) : 0
  const expected = s.expectedMs ? Math.round(s.expectedMs / 1000) : 0
  const pct = expected ? Math.min(95, (secs / expected) * 100) : null
  return (
    <div role="status" className="pointer-events-none fixed inset-x-0 top-3 z-50 flex justify-center px-4">
      <div className="w-full max-w-xs rounded-xl border bg-card p-3 shadow-lg">
        <div className="flex items-center gap-2.5">
          <span className="grid size-8 shrink-0 place-items-center rounded-lg bg-primary/10 text-primary"><Cpu className="size-4" aria-hidden /></span>
          <span className="min-w-0 flex-1">
            <span className="block truncate text-xs font-medium">Loading {modelTitle(s.model?.name ?? 'the model')}</span>
            <span className="block text-xs text-muted-foreground tabular-nums">
              {!expected ? `${secs} s. The first time takes longest.` : secs <= expected ? `${secs} of about ${expected} s` : `${secs} s, almost there`}
            </span>
          </span>
        </div>
        <div className="mt-2.5 h-1.5 overflow-hidden rounded-full bg-muted">
          {pct === null
            ? <div className="h-full w-1/3 animate-pulse rounded-full bg-primary motion-reduce:animate-none" />
            : <div className="h-full origin-left rounded-full bg-primary transition-transform duration-500 ease-linear motion-reduce:transition-none" style={{ transform: `scaleX(${pct / 100})` }} />}
        </div>
      </div>
    </div>
  )
}
