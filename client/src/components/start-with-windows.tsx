import { useQuery, useQueryClient } from '@tanstack/react-query'
import { Switch } from '@/components/ui/switch'
import { toast } from '@/lib/toast'

type LoginItem = { get: () => Promise<boolean>; set: (open: boolean) => Promise<unknown> }

/** Desktop app only: schedules run while Tandemind is in the tray, so starting it with Windows is what makes them dependable. */
export function StartWithWindows() {
  const bridge = (window as unknown as { __FREEAPI_LOGIN_ITEM__?: LoginItem }).__FREEAPI_LOGIN_ITEM__
  const qc = useQueryClient()
  const { data } = useQuery({ queryKey: ['login-item'], queryFn: () => bridge!.get(), enabled: !!bridge })
  if (!bridge || data === undefined) return null
  const set = (on: boolean) => {
    bridge.set(on).then(() => qc.invalidateQueries({ queryKey: ['login-item'] }), () => toast.error('Could not change that setting'))
  }
  return (
    <label className="flex items-center justify-between gap-4 rounded-md border p-3">
      <span className="min-w-0">
        <span className="block text-sm font-medium">Start Tandemind with Windows</span>
        <span className="mt-0.5 block text-xs text-muted-foreground">It starts quietly in the tray, so scheduled tasks run without you opening it.</span>
      </span>
      <Switch checked={data} onCheckedChange={set} aria-label="Start Tandemind with Windows" />
    </label>
  )
}
