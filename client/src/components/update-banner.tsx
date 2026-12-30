import { useState } from 'react'
import { ArrowDownToLine, Loader2, X } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { autoCheckEnabled, useAppUpdate } from '@/lib/app-update'

// "A new version is out", with one button that downloads it, installs it and restarts the app.
// The check can be switched off in Settings. Nothing is downloaded until the button is pressed.

const LATER_KEY = 'update.later'
const read = () => { try { return localStorage.getItem(LATER_KEY) } catch { return null } }

export function UpdateBanner() {
  const [later, setLater] = useState(read)
  const desktop = !!(window as { __FREEAPI_DESKTOP__?: boolean }).__FREEAPI_DESKTOP__
  const { check: { data }, phase, percent, error, install } = useAppUpdate(desktop && autoCheckEnabled())
  if (!desktop || !data?.newer || later === data.tag) return null
  const dismiss = () => {
    try { localStorage.setItem(LATER_KEY, data.tag) } catch { /* not remembered */ }
    setLater(data.tag)
  }
  return (
    <aside aria-label="Update available" className="fixed bottom-4 end-4 z-50 w-[min(20rem,calc(100vw-2rem))] rounded-2xl border bg-card p-4 shadow-lg">
      <div className="flex items-start gap-3">
        <span className="grid size-9 shrink-0 place-items-center rounded-xl bg-primary/10 text-primary"><ArrowDownToLine className="size-5" aria-hidden /></span>
        <div className="min-w-0 flex-1" role="status">
          <p className="text-sm font-semibold">Version {data.latest} is ready</p>
          <p className="mt-0.5 text-xs text-muted-foreground text-pretty">
            {phase === 'downloading' ? 'Downloading from GitHub. You can keep working.'
              : phase === 'installing' ? 'Installing. The app closes and opens again by itself.'
              : `You have ${data.current}. Your chats, keys and models stay as they are.`}
          </p>
        </div>
        {phase === 'idle' && <button type="button" onClick={dismiss} aria-label="Not now" className="-me-1 -mt-1 grid size-7 place-items-center rounded-lg text-muted-foreground hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"><X className="size-4" aria-hidden /></button>}
      </div>
      {error && <p role="alert" className="mt-2 text-xs text-destructive">{error}</p>}
      {phase !== 'installing' && (
        <div className="mt-3 flex gap-2">
          <Button size="sm" className="flex-1" disabled={phase === 'downloading'} onClick={install}>
            {phase === 'downloading' ? <><Loader2 className="size-4 animate-spin motion-reduce:animate-none" aria-hidden />Downloading {percent}%</> : 'Update and restart'}
          </Button>
          {phase === 'idle' && <Button size="sm" variant="ghost" onClick={dismiss}>Later</Button>}
        </div>
      )}
    </aside>
  )
}
