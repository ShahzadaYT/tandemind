import { useEffect, useState } from 'react'
import { Loader2, X } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Dialog, DialogClose, DialogDescription, DialogPopup, DialogTitle } from '@/components/ui/dialog'
import { Switch } from '@/components/ui/switch'
import { CopyButton } from '@/components/copy-button'
import { qrSquares } from '@/lib/qr'

// "Use on your phone", in the desktop app only: open Tandemind in a browser on another device at home.
interface Home { on: boolean; open: boolean; urls: string[]; link: string | null; blocked?: boolean; publicNetwork?: boolean; error?: string }
interface Bridge { get: () => Promise<Home>; set: (on: boolean) => Promise<Home>; setOpen: (open: boolean) => Promise<Home>; networkSettings: () => Promise<void> }
const bridge = () => (window as Window & { __TANDEMIND_HOME_NETWORK__?: Bridge }).__TANDEMIND_HOME_NETWORK__
// eslint-disable-next-line react-refresh/only-export-components
export const canUsePhone = () => bridge() !== undefined

function QrCode({ link }: { link: string }) {
  const path = qrSquares(link).flatMap((row, y) => row.map((on, x) => (on ? `M${x} ${y}h1v1h-1z` : ''))).join('')
  // Always black on white, also in the dark theme: many readers need it.
  return (
    <svg viewBox="-4 -4 41 41" role="img" aria-label="QR code that opens Tandemind on your phone" shapeRendering="crispEdges" className="mx-auto size-56 rounded-xl bg-white">
      <path d={path} fill="#000" />
    </svg>
  )
}

function Problem({ children }: { children: React.ReactNode }) {
  return <div role="alert" className="mt-4 rounded-lg border border-amber-500/40 bg-amber-500/10 px-3 py-2.5 text-sm text-pretty">{children}</div>
}

export function PhoneDialog({ open, onOpenChange }: { open: boolean; onOpenChange: (open: boolean) => void }) {
  const [home, setHome] = useState<Home | null>(null)
  const [busy, setBusy] = useState(false)
  const [failed, setFailed] = useState('')
  const run = async (step: (b: Bridge) => Promise<Home>) => {
    const b = bridge()
    if (!b) return
    setBusy(true); setFailed('')
    try { setHome(await step(b)) } catch (err) { setFailed(err instanceof Error ? err.message : String(err)) } finally { setBusy(false) }
  }
  // eslint-disable-next-line react-hooks/set-state-in-effect
  useEffect(() => { if (open) void run(b => b.get()) }, [open])
  const error = home?.error || failed
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogPopup maxWidth="max-w-md">
        <div className="flex items-start justify-between gap-4">
          <DialogTitle className="text-lg font-semibold">Use on your phone</DialogTitle>
          <DialogClose render={<Button variant="ghost" size="icon" aria-label="Close" className="-me-2 -mt-1" />}><X /></DialogClose>
        </div>
        {!home ? (error ? <Problem>{error}</Problem> : <p className="flex items-center gap-2 py-10 text-sm text-muted-foreground"><Loader2 className="size-4 animate-spin motion-reduce:animate-none" aria-hidden />One moment…</p>)
          : home.on ? (
            <>
              <DialogDescription className="mt-1 text-pretty">Point your phone's camera at the code and tap the link. The phone must be on the same Wi-Fi as this PC.</DialogDescription>
              {error && <Problem>{error}</Problem>}
              {home.publicNetwork ? (
                <Problem>
                  <p>Windows treats this network as public, so it keeps phones out. If this is your home, choose Private network in Windows.</p>
                  <div className="mt-2 flex gap-2">
                    <Button size="sm" variant="outline" onClick={() => void bridge()?.networkSettings()}>Open Windows settings</Button>
                    <Button size="sm" variant="ghost" disabled={busy} onClick={() => void run(b => b.get())}>Check again</Button>
                  </div>
                </Problem>
              ) : home.blocked && (
                <Problem>
                  <p>Windows Firewall keeps your phone out.</p>
                  <Button size="sm" variant="outline" className="mt-2" disabled={busy} onClick={() => void run(b => b.set(true))}>Let my phone in</Button>
                </Problem>
              )}
              {home.link ? <div className="mt-5"><QrCode link={home.link} /></div> : <Problem>This PC is not connected to a home network.</Problem>}
              {home.urls.length > 0 && (
                <div className="mt-4 text-center text-xs text-muted-foreground">
                  {home.open ? 'Or type this address:' : 'On a laptop, copy this link:'}
                  <p className="mt-1 flex items-center justify-center gap-1.5 font-mono text-sm text-foreground select-text">{home.urls[0]}<CopyButton text={home.open ? home.urls[0] : home.link ?? home.urls[0]} className="size-7" label="Copy the link" /></p>
                </div>
              )}
              <p className="mt-4 text-sm text-muted-foreground text-pretty">Want an icon on your phone? On an iPhone tap Share, on Android tap the menu, then <span className="text-foreground">Add to Home Screen</span>.</p>
              <label className="mt-5 flex items-start justify-between gap-4 border-t pt-4">
                <span className="min-w-0">
                  <span className="block text-sm font-medium">Open without scanning</span>
                  <span className="mt-0.5 block text-xs text-muted-foreground text-pretty">{home.open ? 'Everyone on your home network can chat, see your saved keys and use the agent on this PC.' : 'Only devices that scanned the code get in.'}</span>
                </span>
                <Switch checked={home.open} disabled={busy} onCheckedChange={on => void run(b => b.setOpen(on))} className="mt-0.5" />
              </label>
              <div className="mt-4 flex flex-wrap items-center justify-between gap-2 border-t pt-4">
                {home.open ? <span /> : <Button size="sm" variant="ghost" className="-ms-2.5" disabled={busy} onClick={() => void run(b => b.setOpen(false))}>Sign out all devices</Button>}
                <Button size="sm" variant="outline" disabled={busy} onClick={() => void run(b => b.set(false))}>Turn off</Button>
              </div>
            </>
          ) : (
            <>
              <DialogDescription className="mt-1 text-pretty">Chat with your own models from your phone, a tablet or a laptop. They run on this PC, and it only works at home.</DialogDescription>
              {error && <Problem>{error}</Problem>}
              <Button className="mt-5 h-10 w-full" disabled={busy} onClick={() => void run(b => b.set(true))}>{busy && <Loader2 className="animate-spin motion-reduce:animate-none" aria-hidden />}{busy ? 'Turning on…' : 'Turn on'}</Button>
              <p className="mt-3 text-xs text-muted-foreground text-pretty">Windows may ask once for permission: press Yes. A device you let in can see your saved keys and use the agent on this PC.</p>
            </>
          )}
      </DialogPopup>
    </Dialog>
  )
}

/** Settings > General. */
export function PhoneRow() {
  const [open, setOpen] = useState(false)
  if (!canUsePhone()) return null
  return (
    <div className="flex items-center justify-between gap-6 py-4">
      <div className="min-w-0">
        <p className="text-sm font-medium">Use on your phone</p>
        <p className="mt-0.5 text-xs text-muted-foreground text-pretty">Open Tandemind on a phone, tablet or laptop at home.</p>
      </div>
      <Button size="sm" variant="outline" onClick={() => setOpen(true)}>Open</Button>
      <PhoneDialog open={open} onOpenChange={setOpen} />
    </div>
  )
}
