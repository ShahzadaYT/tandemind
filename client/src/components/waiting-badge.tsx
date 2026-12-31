import { useQuery } from '@tanstack/react-query'
import { listAgentThreads } from '@/lib/agent'
import { listSchedules } from '@/lib/schedules'

/** How many tasks are stopped waiting for the person, for a yes or an answer. `agent` is every agent task but the teams, which have their own. Draws nothing at zero. */
export function WaitingBadge({ of }: { of: 'agent' | 'scheduled' | 'teams' }) {
  const { data } = useQuery({ queryKey: ['schedules'], queryFn: listSchedules, refetchInterval: 10_000, retry: false })
  const { data: threads } = useQuery({ queryKey: ['agent-threads'], queryFn: listAgentThreads, refetchInterval: 5000, retry: false, enabled: of === 'agent' })
  const waiting = (team: boolean) => (Array.isArray(data) ? data : []).filter(s => !!s.steps === team && (s.waiting || s.question)).length
  const n = of === 'agent' ? Math.max(0, (Array.isArray(threads) ? threads.filter(t => t.waiting).length : 0) - (Array.isArray(data) ? data.filter(s => s.steps && s.waiting).length : 0))
    : waiting(of === 'teams')
  if (n === 0) return null
  return (
    <span className="ms-auto inline-flex min-w-5 items-center justify-center rounded-full bg-amber-500 px-1.5 text-xs font-medium text-black tabular-nums">
      {n}<span className="sr-only"> waiting for you</span>
    </span>
  )
}
