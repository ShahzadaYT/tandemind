import { useState } from 'react'
import { Button } from '@/components/ui/button'
import { ConfirmButton } from '@/components/confirm-button'
import { Switch } from '@/components/ui/switch'
import { RELEASES_URL, autoCheckEnabled, setAutoCheck, useAppUpdate } from '@/lib/app-update'

// Settings > General: which version this is, and one button to get the newest.
export function AppUpdateRow() {
  const [auto, setAuto] = useState(autoCheckEnabled)
  const { check: { data, error: checkError, isFetching, refetch }, phase, percent, error, install } = useAppUpdate(false)
  const version = (window as { __FREEAPI_VERSION__?: string | null }).__FREEAPI_VERSION__ ?? data?.current
  const problem = error || (!isFetching && checkError ? checkError.message : '')
  const status = phase === 'downloading' ? `Downloading ${data?.latest ?? 'the new version'} from GitHub: ${percent}%`
    : phase === 'installing' ? 'Installing. Tandemind closes and opens again by itself.'
    : isFetching ? 'Checking…'
    : problem ? problem
    : data?.newer ? `Version ${data.latest} is ready to install.`
    : data ? 'This is the newest version.'
    : 'Check GitHub for a newer version.'
  return (
    <>
    <label className="flex items-center justify-between gap-6 py-4">
      <span className="min-w-0">
        <span className="block text-sm font-medium">Tell me when there is an update</span>
        <span className="mt-0.5 block text-xs text-muted-foreground">Asks GitHub for the newest version a few times a day. Nothing downloads until you press Update.</span>
      </span>
      <Switch aria-label="Tell me when there is an update" checked={auto} onCheckedChange={on => { setAuto(on); setAutoCheck(on) }} />
    </label>
    <div className="flex flex-col gap-2 py-4 sm:flex-row sm:items-center sm:justify-between sm:gap-6">
      <div className="min-w-0">
        <p className="text-sm font-medium">Tandemind{version ? ` ${version}` : ''}</p>
        <p className={`mt-0.5 text-xs ${problem && phase === 'idle' && !isFetching ? 'text-destructive' : 'text-muted-foreground'}`} role="status">{status}</p>
        <a href={RELEASES_URL} target="_blank" rel="noreferrer noopener" className="mt-1 inline-block text-xs text-muted-foreground underline underline-offset-4 hover:text-foreground">What's new</a>
      </div>
      {data?.newer
        ? <ConfirmButton size="sm" variant="default" confirmLabel="Restart and update?" disabled={phase !== 'idle'} onConfirm={install}>Update now</ConfirmButton>
        : <Button size="sm" variant="outline" disabled={isFetching} onClick={() => void refetch()}>Check for updates</Button>}
    </div>
    </>
  )
}
