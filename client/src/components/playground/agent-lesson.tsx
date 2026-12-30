import { useState } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { Check, Circle, GraduationCap } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Markdown } from '@/components/markdown'
import { answerAgentLesson, isActive, learnFromRun, type AgentRun } from '@/lib/agent'

/** The agent's own list of steps for a longer job, ticked off as it goes. */
export function PlanList({ run }: { run: AgentRun }) {
  if (!run.plan?.length) return null
  const done = run.plan.filter(p => p.done).length
  const next = isActive(run.status) ? run.plan.findIndex(p => !p.done) : -1
  return (
    <section className="ms-2 rounded-xl border bg-card p-3" aria-label="Plan">
      <p className="text-xs font-medium">Plan <span className="font-normal text-muted-foreground tabular-nums">{done} of {run.plan.length} done</span></p>
      <ul className="mt-2 space-y-1.5">
        {run.plan.map((p, i) => (
          <li key={i} className={`flex gap-2 text-sm ${p.done || i !== next ? 'text-muted-foreground' : 'font-medium'}`} aria-current={i === next ? 'step' : undefined}>
            {p.done ? <Check className="mt-0.5 size-4 shrink-0 text-primary" aria-label="Done" /> : <Circle className="mt-0.5 size-4 shrink-0" aria-label="Open" />}
            <span className="min-w-0 break-words">{p.text}</span>
          </li>
        ))}
      </ul>
    </section>
  )
}

/** What a finished job taught. Nothing is kept until the person has read it and said so. */
export function LessonCard({ run }: { run: AgentRun }) {
  const qc = useQueryClient()
  const [busy, setBusy] = useState(false)
  const [asked, setAsked] = useState(false)
  const [note, setNote] = useState('')
  const l = run.lesson
  const act = async (what: () => Promise<unknown>) => {
    setBusy(true); setNote('')
    try { await what() } catch (e) { setNote(e instanceof Error ? e.message : 'That did not work') } finally {
      setBusy(false)
      void qc.invalidateQueries({ queryKey: ['agent-run', run.id] })
      void qc.invalidateQueries({ queryKey: ['skills'] })
    }
  }
  if (run.status !== 'done') return null
  const problem = note && <p role="alert" className="mt-2 text-xs text-destructive">{note}</p>
  if (l?.state === 'thinking') return <p role="status" className="px-2 text-xs text-muted-foreground">Writing down what this job taught…</p>
  if (l?.state === 'saved') return <p role="status" className="flex items-center gap-1.5 px-2 text-xs text-muted-foreground"><Check className="size-3.5 shrink-0" aria-hidden />Saved as the skill “{l.name}”. It is used from now on.</p>
  if (l?.state === 'offered') return (
    <section className="ms-2 rounded-xl border bg-card p-3" aria-label="New skill">
      <p className="flex items-center gap-2 text-sm font-medium"><GraduationCap className="size-4 shrink-0" aria-hidden />{l.replaces ? `Improve the skill “${l.name}”?` : `Keep this as the skill “${l.name}”?`}</p>
      <p className="mt-1 text-sm break-words text-muted-foreground">{l.description}</p>
      <details className="mt-2">
        <summary className="cursor-pointer rounded-md py-1 text-xs text-muted-foreground hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">Read what it says</summary>
        <div className="mt-1 max-h-72 overflow-auto rounded-lg bg-muted p-3 text-sm break-words"><Markdown>{l.body ?? ''}</Markdown></div>
      </details>
      <div className="mt-3 flex flex-wrap gap-2">
        <Button size="sm" disabled={busy} onClick={() => void act(() => answerAgentLesson(run.id, true))}>{l.replaces ? 'Improve skill' : 'Save skill'}</Button>
        <Button size="sm" variant="ghost" disabled={busy} onClick={() => void act(() => answerAgentLesson(run.id, false))}>No thanks</Button>
      </div>
      {problem}
    </section>
  )
  if (l?.state === 'nothing' && asked) return <p role="status" className="px-2 text-xs text-muted-foreground">{l.why ? `Could not write it down: ${l.why}` : 'Nothing in this job that would help with others.'}</p>
  if (l || run.steps.filter(s => s.kind === 'tool').length < 4) return null
  return (
    <div className="ps-1">
      <Button size="sm" variant="ghost" disabled={busy} onClick={() => { setAsked(true); void act(() => learnFromRun(run.id)) }}><GraduationCap className="size-3.5" />Make a skill from this</Button>
      {problem}
    </div>
  )
}
