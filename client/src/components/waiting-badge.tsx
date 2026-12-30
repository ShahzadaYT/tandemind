import { useQuery } from '@tanstack/react-query'
import { listAgentThreads } from '@/lib/agent'
import { listSchedules } from '@/lib/schedules'

/** How many tasks are stopped waiting for the person: the scheduled ones, or with `all` every agent task. Draws nothing at zero. */
export function WaitingBadge({ all = false }: { all?: boolean }) {
  const { data } = useQuery({ queryKey: ['schedules'], queryFn: listSchedules, refetchInterval: 10_000, retry: false })
  const { data: threads } = useQuery({ queryKey: ['agent-threads'], queryFn: listAgentThreads, refetchInterval: 5000, retry: false, enabled: all })
  const n = all && Array.isArray(threads) ? threads.filter(t => t.waiting).length : Array.isArray(data) ? data.filter(s => s.waiting).length : 0
  if (n === 0) return null
  return (
    <span className="ms-auto inline-flex min-w-5 items-center justify-center rounded-full bg-amber-500 px-1.5 text-xs font-medium text-black tabular-nums">
      {n}<span className="sr-only"> waiting for your approval</span>
    </span>
  )
}
