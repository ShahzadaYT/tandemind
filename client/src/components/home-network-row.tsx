import { useEffect, useState } from 'react'
import { Button } from '@/components/ui/button'
import { ConfirmButton } from '@/components/confirm-button'
import { CopyButton } from '@/components/copy-button'

// Settings > General, in the desktop app only: open Tandemind in a browser on another device at home.
interface HomeNetwork { on: boolean; urls: string[] }
interface Bridge { get: () => Promise<HomeNetwork>; set: (on: boolean) => Promise<void> }
const bridge = () => (window as Window & { __TANDEMIND_HOME_NETWORK__?: Bridge }).__TANDEMIND_HOME_NETWORK__

export function HomeNetworkRow() {
  const [state, setState] = useState<HomeNetwork | null>(null)
  const [busy, setBusy] = useState(false)
  useEffect(() => {
    let gone = false
    void bridge()?.get().then(s => { if (!gone) setState(s) })
    return () => { gone = true }
  }, [])
  if (!state) return null
  const set = (on: boolean) => { setBusy(true); void bridge()?.set(on).catch(() => setBusy(false)) }
  return (
    <div className="flex flex-col gap-2 py-4 sm:flex-row sm:items-center sm:justify-between sm:gap-6">
      <div className="min-w-0">
        <p className="text-sm font-medium">Use from other devices at home</p>
        {state.on ? (
          <>
            <p className="mt-0.5 text-xs text-muted-foreground">Open this address in a browser on a phone or laptop on your home network. If Windows asks about the firewall, press Allow on this PC first.</p>
            {state.urls.length === 0 && <p className="mt-1 text-xs text-destructive">This PC is not connected to a home network.</p>}
            {state.urls.map(url => (
              <p key={url} className="mt-1 flex items-center gap-1 font-mono text-sm select-text">{url}<CopyButton text={url} className="size-7" label={`Copy ${url}`} /></p>
            ))}
          </>
        ) : (
          <p className="mt-0.5 text-xs text-muted-foreground text-pretty">No password: anyone on your home network can chat, read your saved keys and let the agent work on this PC. Tandemind restarts.</p>
        )}
      </div>
      {state.on
        ? <Button size="sm" variant="outline" disabled={busy} onClick={() => set(false)}>Turn off</Button>
        : <ConfirmButton size="sm" variant="outline" confirmLabel="Restart and turn on?" disabled={busy} onConfirm={() => set(true)}>Turn on</ConfirmButton>}
    </div>
  )
}
