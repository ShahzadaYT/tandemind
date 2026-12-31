import { Link } from 'react-router-dom'
import { modelTitle } from '@/lib/model-title'
import { cardTime } from '@/lib/card-time'
import { UseCardNow } from '@/components/loading-model'
import { useEngine } from '@/hooks/use-chat-models'

const DOTS = { ready: 'bg-emerald-500', loading: 'bg-amber-500 animate-pulse motion-reduce:animate-none', error: 'bg-destructive', idle: 'bg-muted-foreground/40' }

/** What the model on this PC is doing, from every page. Opens the Models page. */
export function EngineChip({ compact }: { compact?: boolean }) {
  const s = useEngine()?.state
  if (!s) return null
  const name = modelTitle(s.model?.name ?? 'the model')
  // A render or a game has the card: the model stands aside until it is done.
  const away = s.card && s.status !== 'loading' ? s.card : null
  const title = away ? `${away.asked ? 'A render' : away.by} has the card` : s.status === 'ready' ? name : s.status === 'loading' ? `Loading ${name}` : s.status === 'error' ? 'Model did not start' : 'No model loaded'
  const detail = away ? cardTime(away) : s.status === 'ready'
    ? [s.speed?.last ? `${Math.round(s.speed.last)} tokens/s` : '', s.vramMiB ? `${(s.vramMiB / 1024).toFixed(1)} GB` : '', s.model?.hasVision ? 'Vision' : 'Text only'].filter(Boolean).join(' · ')
    : s.status === 'loading' ? 'About half a minute' : s.status === 'error' ? 'Open Models to see why' : 'Loads by itself when needed'
  const chip = (
    <Link to="/models/local" title={`${title}. ${detail}`} aria-label={compact ? `${title}. ${detail}` : undefined}
      className={`flex min-h-11 min-w-0 flex-1 items-center gap-2.5 rounded-lg text-start transition-colors hover:bg-sidebar-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring ${compact ? 'justify-center' : 'px-3 py-1.5'}`}>
      <span aria-hidden className={`size-2 shrink-0 rounded-full ${away ? DOTS.loading : DOTS[s.status]}`} />
      {!compact && <span className="min-w-0"><span className="block truncate text-[13px] font-medium">{title}</span><span className="block truncate text-xs text-muted-foreground tabular-nums">{detail}</span></span>}
    </Link>
  )
  return (
    <div className="rounded-lg border border-sidebar-border">
      <div className="flex">{chip}</div>
      {!compact && away && !away.asked && away.waiting > 0 && <div className="px-3 pb-2.5 ps-[30px]"><UseCardNow /></div>}
    </div>
  )
}
