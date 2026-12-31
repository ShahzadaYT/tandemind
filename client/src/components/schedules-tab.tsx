import { useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { Eye, Pause, Play, Plus } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { ConfirmButton } from '@/components/confirm-button'
import { AgentPanel } from '@/components/playground/agent-panel'
import { ScheduleForm } from '@/components/schedule-form'
import { StartWithWindows } from '@/components/start-with-windows'
import { modelName, useJobModels } from '@/hooks/use-job-models'
import { toast } from '@/lib/toast'
import { listRecipes } from '@/lib/recipes'
import { deleteSchedule, listSchedules, runScheduleNow, setScheduleEnabled, statusText, whenText, willRun, type Schedule } from '@/lib/schedules'

// Agent > Scheduled: recipes that run on a timer. A scheduled run is an
// ordinary agent run, so it stops and waits here for Approve / Refuse; the
// server files it in History when it ends. Bots have their own page.

export function SchedulesTab({ onMakeRecipe }: { onMakeRecipe: () => void }) {
  const qc = useQueryClient()
  const { data, isLoading, isError, refetch } = useQuery({ queryKey: ['schedules'], queryFn: listSchedules, refetchInterval: 5000, staleTime: 0 })
  const { data: recipes } = useQuery({ queryKey: ['recipes'], queryFn: listRecipes })
  const models = useJobModels()
  const [adding, setAdding] = useState(false)
  const [viewing, setViewing] = useState<string | null>(null)
  const refresh = () => qc.invalidateQueries({ queryKey: ['schedules'] })
  const act = (p: Promise<unknown>) => p.then(refresh).catch(e => toast.error(e instanceof Error ? e.message : 'That did not work'))
  const runNow = (s: Schedule) => runScheduleNow(s.id).then(r => { setViewing(r.id); void refresh() }).catch(e => toast.error(e instanceof Error ? e.message : 'Could not start it'))

  if (viewing) {
    return (
      <div className="flex h-[70dvh] flex-col rounded-md border">
        <AgentPanel key={viewing} model="auto" mode="" onSaved={() => {}} attach={{ runId: viewing }} backLabel="Back to scheduled" onBack={() => { setViewing(null); void refresh() }} />
      </div>
    )
  }
  const list = (data ?? []).filter(s => !s.steps)
  return (
    <div className="max-w-3xl space-y-4">
      <p className="text-sm text-muted-foreground">
        Run a recipe by itself, once or as often as you like. It still waits for you before it writes a file or runs a command, and the result lands in Chat &gt; History. You can close the window and they still run, as long as Tandemind is in the tray. A time it was quit or the PC was asleep for shows as missed.
      </p>
      <StartWithWindows />
      {isLoading && <p className="text-sm text-muted-foreground">Loading…</p>}
      {isError && <p role="alert" className="text-sm text-destructive">Could not load schedules. <button className="underline" onClick={() => void refetch()}>Retry</button></p>}
      {!isLoading && !isError && list.length === 0 && !adding && <p className="py-4 text-sm text-muted-foreground">Nothing is scheduled.</p>}
      <ul className="divide-y rounded-md border empty:hidden">
        {list.map(s => {
          const name = s.recipe ?? 'Deleted recipe'
          return (
            <li key={s.id} className="flex flex-col gap-2 p-3 sm:flex-row sm:items-start">
              <div className="min-w-0 flex-1">
                <p className="text-sm font-medium break-words">{name}{!s.enabled && <span className="ms-2 rounded bg-muted px-1.5 py-0.5 text-xs font-normal text-muted-foreground">Paused</span>}</p>
                {s.model && <p className="mt-0.5 text-xs break-words text-muted-foreground">{modelName(models, s.model)}</p>}
                <p className="mt-0.5 text-xs text-muted-foreground tabular-nums">
                  {whenText(s.when)}{willRun(s) && <> · next {new Date(s.nextAt).toLocaleString([], { weekday: 'short', hour: '2-digit', minute: '2-digit' })}</>}
                </p>
                {s.lastStatus && (
                  <p className={`mt-1 text-xs ${s.lastStatus === 'error' ? 'text-destructive' : 'text-muted-foreground'}`} role="status">
                    {statusText(s)}{s.lastMessage && `: ${s.lastMessage}`}
                  </p>
                )}
              </div>
              <div className="flex shrink-0 flex-wrap items-center gap-1">
                {s.runId
                  ? <Button size="sm" onClick={() => setViewing(s.runId!)}><Eye className="size-3.5" />Open run</Button>
                  : <Button size="sm" variant="outline" disabled={!s.recipe} onClick={() => void runNow(s)}><Play className="size-3.5" />Run now</Button>}
                <Button size="icon-sm" variant="ghost" aria-label={`${s.enabled ? 'Pause' : 'Resume'} ${name}`} title={s.enabled ? 'Pause' : 'Resume'} onClick={() => void act(setScheduleEnabled(s.id, !s.enabled))}>
                  {s.enabled ? <Pause className="size-4" /> : <Play className="size-4" />}
                </Button>
                <ConfirmButton size="xs" aria-label={`Delete schedule for ${name}`} title="Delete" onConfirm={() => void act(deleteSchedule(s.id))}>Delete</ConfirmButton>
              </div>
            </li>
          )
        })}
      </ul>
      {adding && recipes
        ? <ScheduleForm team={false} recipes={recipes} models={models} onSaved={(s, run) => { setAdding(false); void refresh(); if (run) void runNow(s) }} onCancel={() => setAdding(false)} />
        : recipes?.length === 0
          ? <p className="text-sm text-muted-foreground"><button type="button" className="underline" onClick={onMakeRecipe}>Make a recipe first</button>, then schedule it here.</p>
          : <Button size="sm" variant="outline" disabled={!recipes} onClick={() => setAdding(true)}><Plus className="size-4" />New schedule</Button>}
    </div>
  )
}
