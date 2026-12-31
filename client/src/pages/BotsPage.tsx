import { useEffect, useRef, useState } from 'react'
import { keepPreviousData, useQuery, useQueryClient } from '@tanstack/react-query'
import { ArrowLeft, Copy, ListTree, Loader2, Mic, Pause, Pencil, Play, Plus, Send, Square, Trash2 } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Textarea } from '@/components/ui/textarea'
import { ConfirmButton } from '@/components/confirm-button'
import { Markdown } from '@/components/markdown'
import { AgentPanel } from '@/components/playground/agent-panel'
import { ScheduleForm } from '@/components/schedule-form'
import { UseCardNow } from '@/components/loading-model'
import { SpeechSetupDialog } from '@/components/voice/voice-settings'
import { SideHandle } from '@/components/side-handle'
import { useEngine } from '@/hooks/use-chat-models'
import { useDictation } from '@/hooks/use-dictation'
import { modelName, useJobModels } from '@/hooks/use-job-models'
import { useSideWidth } from '@/hooks/use-side-width'
import { stopAgentRun } from '@/lib/agent'
import { apiFetch } from '@/lib/api'
import { EXAMPLES, type Example } from '@/lib/bot-examples'
import { listRecipes } from '@/lib/recipes'
import {
  deleteSchedule, listSchedules, runScheduleNow, setScheduleEnabled, statusText, talkToTeam, teamChat, whenText, willRun,
  type Schedule, type TeamLine,
} from '@/lib/schedules'
import { toast } from '@/lib/toast'
import { appendDictation } from '@/lib/transcription'
import { autoSend } from '@/lib/voice'

// Bots: one bot, or a team that works one after another. On the left all of
// them with what they are doing now; on the right the chat of the open one,
// with every report in it and a box to write back.

const KEY = 'bots.open'
const errorText = (e: unknown, other: string) => (e instanceof Error ? e.message : other)
const botName = (s: Schedule, i: number) => s.steps?.[i]?.recipe ?? 'Deleted recipe'
const needsYou = (s: Schedule) => !!s.waiting || !!s.question
const clock = (at: number) => new Date(at).toLocaleString([], { weekday: 'short', hour: '2-digit', minute: '2-digit' })

/** The last thing the bot did, in words. */
const DOING: Record<string, string> = {
  web_search: 'searched the web', fetch_url: 'read a web page', read_file: 'read a file', list_folder: 'looked through the folder',
  search_files: 'searched the files', write_file: 'wrote a file', edit_file: 'changed a file', edit_lines: 'changed a file', run_command: 'ran a command', plan: 'made a plan',
}

/** The line under a name in the list. */
function shortStatus(s: Schedule): string {
  if (s.waiting) return 'Needs your approval'
  if (s.question) return 'Has a question for you'
  if (s.runId) return s.steps!.length > 1 ? `Working: ${botName(s, s.step ?? 0)}` : 'Working'
  if (!s.enabled) return 'Paused'
  if (s.lastStatus && s.lastStatus !== 'done') return statusText(s)
  return willRun(s) ? `Next run ${clock(s.nextAt)}` : s.lastAt ? `Last run ${clock(s.lastAt)}` : 'Not run yet'
}

function Working({ s }: { s: Schedule }) {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => { const t = setInterval(() => setNow(Date.now()), 1000); return () => clearInterval(t) }, [])
  const sec = Math.max(0, Math.round((now - (s.lastAt ?? now)) / 1000))
  // The usual reasons that nothing seems to happen: something else has the card, or the model is loading.
  const engine = useEngine()?.state
  const holder = engine?.card && engine.card.waiting > 0 ? (engine.card.asked ? 'a render' : engine.card.by.replace(/^A /, 'a ')) : null
  const time = sec < 60 ? `${sec} s` : `${Math.floor(sec / 60)} min ${sec % 60} s`
  return (
    <p className="flex flex-wrap items-center gap-x-2 gap-y-1 text-sm text-muted-foreground">
      <span className={`size-2 rounded-full motion-safe:animate-pulse ${holder ? 'bg-amber-500' : 'bg-primary'}`} aria-hidden />
      <span role="status"><span className="font-medium text-foreground">{botName(s, s.step ?? 0)}</span> {holder ? 'waits for the graphics card' : 'is working'}{s.steps!.length > 1 && !s.only ? `, bot ${(s.step ?? 0) + 1} of ${s.steps!.length}` : ''}. {holder ? `In use by ${holder}. It goes on by itself.` : engine?.status === 'loading' ? 'The model is loading.' : s.doing ? `It just ${DOING[s.doing] ?? 'finished a step'}.` : 'Waiting for the first answer of the model.'}</span>
      <span className="tabular-nums">{time}</span>
      {holder && <UseCardNow />}
    </p>
  )
}

const LONG = 1500
function Line({ line, newest, models }: { line: TeamLine; newest: boolean; models: ReturnType<typeof useJobModels> }) {
  const [all, setAll] = useState(false)
  if (line.who === 'app') return <li className="text-xs break-words text-muted-foreground">{line.text} <span className="tabular-nums">{clock(line.at)}</span></li>
  if (line.who === 'you') return <li className="ms-auto max-w-[85%] rounded-lg bg-muted px-3 py-2 text-sm break-words whitespace-pre-wrap"><span className="sr-only">You: </span>{line.name && <span className="block text-xs text-muted-foreground">To {line.name}</span>}{line.text}</li>
  const folded = !newest && !all && line.text.length > LONG
  return (
    <li className="space-y-1.5">
      <p className="flex flex-wrap items-baseline gap-x-2 text-xs text-muted-foreground">
        <span className="text-sm font-semibold text-foreground">{line.name}</span>
        {line.at > 0 && <span className="tabular-nums">{clock(line.at)}</span>}{line.model && <span className="break-all">{modelName(models, line.model)}</span>}{line.web && <span title="Counted by the app, not said by the bot">{line.web}</span>}
      </p>
      <div className="text-sm break-words"><Markdown>{folded ? `${line.text.slice(0, LONG)}…` : line.text}</Markdown></div>
      {folded && <Button size="xs" variant="outline" onClick={() => setAll(true)}>Show the whole report</Button>}
      {!folded && <Button size="xs" variant="ghost" className="-ms-2 text-muted-foreground" aria-label={`Copy the report of ${line.name}`} onClick={() => { navigator.clipboard.writeText(line.text).then(() => toast.success('Copied'), () => toast.error('Could not copy it')) }}><Copy className="size-3.5" />Copy</Button>}
      {!!line.files?.length && <p className="text-xs break-all text-muted-foreground">Files it changed: {line.files.join(', ')}</p>}
    </li>
  )
}

function Chat({ s, onEdit, onSteps, onBack, refresh, models }: { s: Schedule; onEdit: () => void; onSteps: () => void; onBack: () => void; refresh: () => Promise<unknown>; models: ReturnType<typeof useJobModels> }) {
  const { data: lines, isError, refetch } = useQuery({
    // Asked again at once when a bot starts, ends or asks something.
    queryKey: ['team-chat', s.id, s.runId, s.lastStatus], queryFn: () => teamChat(s.id), refetchInterval: 5000, staleTime: 0, placeholderData: keepPreviousData })
  const [text, setText] = useState('')
  const [to, setTo] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const end = useRef<HTMLDivElement>(null)
  const count = lines?.length
  useEffect(() => { end.current?.scrollIntoView({ block: 'end' }) }, [count, s.runId, s.question])
  const steps = s.steps!
  const complete = steps.every(b => b.recipe)
  const they = steps.length > 1 ? 'they' : 'it'
  const act = async (p: () => Promise<unknown>) => {
    setBusy(true); setError('')
    try { await p(); await refresh(); return true }
    catch (e) { setError(errorText(e, 'That did not work')); return false }
    finally { setBusy(false) }
  }
  const step = s.question || to === '' || !steps[Number(to)] ? undefined : Number(to)
  const send = async () => {
    if (!text.trim() || busy || s.runId) return
    if (await act(() => talkToTeam(s.id, text.trim(), step))) setText('')
  }
  // Bots that all stay on this PC: then what you say stays here too.
  const [setup, setSetup] = useState(false)
  const box = useRef<HTMLTextAreaElement>(null)
  const { data: key } = useQuery<{ apiKey: string }>({ queryKey: ['unified-key'], queryFn: () => apiFetch('/api/settings/api-key') })
  const voice = useDictation({ apiKey: key?.apiKey, here: steps.every(b => b.model === 'private' || !!b.model?.startsWith('local/')), onSetup: () => setSetup(true), onSend: () => void send(),
    onText: said => { setText(t => appendDictation(t, said)); window.setTimeout(() => box.current?.focus()) } })
  const newest = (lines ?? []).findLastIndex(l => l.who === 'bot')
  return (
    <>
      <header className="flex flex-wrap items-center gap-x-3 gap-y-2 border-b px-4 py-2.5">
        <Button size="icon-sm" variant="ghost" className="md:hidden" aria-label="Back to all bots" onClick={onBack}><ArrowLeft className="size-4" /></Button>
        <div className="min-w-0 flex-1 basis-48">
          <h1 className="truncate text-base font-semibold" title={s.name}>{s.name}</h1>
          <p className="truncate text-xs text-muted-foreground" title={steps.map((_, i) => botName(s, i)).join(', then ')}>{steps.map((b, i) => `${botName(s, i)}${b.model ? ` (${modelName(models, b.model)})` : ''}`).join(', then ')} · {whenText(s.when)}</p>
        </div>
        <div className="flex items-center gap-1">
          {s.runId
            ? <Button size="sm" variant="outline" disabled={busy} onClick={() => void act(() => stopAgentRun(s.runId!))}><Square className="size-3.5" />Stop</Button>
            : <Button size="sm" disabled={!complete || busy} onClick={() => void act(() => runScheduleNow(s.id))}><Play className="size-3.5" />{s.question ? 'Start over' : 'Run now'}</Button>}
          {s.when.every !== 'never' && <Button size="icon-sm" variant="ghost" aria-label={s.enabled ? 'Pause the schedule' : 'Resume the schedule'} title={s.enabled ? 'Pause the schedule' : 'Resume the schedule'} onClick={() => void act(() => setScheduleEnabled(s.id, !s.enabled))}>{s.enabled ? <Pause className="size-4" /> : <Play className="size-4" />}</Button>}
          <Button size="icon-sm" variant="ghost" disabled={!!s.runId} aria-label="Edit" title={s.runId ? 'Stop it first to edit' : 'Edit'} onClick={onEdit}><Pencil className="size-4" /></Button>
          <ConfirmButton size="icon-sm" armedSize="sm" aria-label={`Delete ${s.name}`} title="Delete" onConfirm={() => void act(() => deleteSchedule(s.id)).then(ok => { if (ok) onBack() })}><Trash2 className="size-4" /></ConfirmButton>
        </div>
      </header>
      <div className="min-h-0 flex-1 overflow-y-auto">
        <div className="mx-auto flex max-w-3xl flex-col gap-5 px-4 py-5">
          {isError && <p role="alert" className="text-sm text-destructive">Could not load the chat. <button className="underline" onClick={() => void refetch()}>Retry</button></p>}
          {lines?.length === 0 && !s.runId && <p className="text-sm text-muted-foreground">Nothing here yet. Press Run now, or write below what you want this time.</p>}
          <ol aria-label="Chat" className="flex flex-col gap-5 empty:hidden">{lines?.map((l, i) => <Line key={`${l.at}-${i}`} line={l} newest={i === newest} models={models} />)}</ol>
          {s.runId && !s.waiting && <div className="flex flex-wrap items-center justify-between gap-2"><Working key={s.runId} s={s} /><Button size="sm" variant="ghost" onClick={onSteps}><ListTree className="size-3.5" />Show the steps</Button></div>}
          {s.waiting && (
            <div role="status" className="flex flex-wrap items-center justify-between gap-3 rounded-md border border-amber-500 p-3">
              <p className="text-sm"><span className="font-medium">{botName(s, s.step ?? 0)}</span> needs your approval before it goes on.</p>
              <Button size="sm" onClick={onSteps}>See what it asks</Button>
            </div>
          )}
          <div ref={end} />
        </div>
      </div>
      <form className="border-t px-4 py-3" onSubmit={e => { e.preventDefault(); if (voice.phase === 'recording') void voice.finish(); else void send() }}>
        <div className="mx-auto max-w-3xl space-y-2">
          {s.question && <p className="flex items-center gap-2 text-sm"><span aria-hidden className="size-2 rounded-full bg-amber-500" /><span><span className="font-medium">{botName(s, s.step ?? 0)}</span> waits for your answer.</span></p>}
          {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
          <Textarea ref={box} rows={2} maxLength={4000} className="max-h-48 resize-none" aria-label={s.question ? 'Your answer' : 'Message'} value={text} disabled={!!s.runId || !complete}
            placeholder={!complete ? 'A recipe was deleted. Press Edit to give that bot a new job.' : s.runId ? 'You can write when the work is done.' : s.question ? 'Your answer' : step === undefined ? `What should ${they} do this time?` : `What should ${botName(s, step)} change or do?`}
            onChange={e => setText(e.target.value)}
            onKeyDown={e => { if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); if (voice.phase === 'recording') void voice.finish(); else void send() } }} />
          <div className="flex items-center gap-2">
            {steps.length > 1 && !s.question && (
              <label className="flex min-w-0 items-center gap-2 text-xs text-muted-foreground">To
                <select className="h-8 min-w-0 rounded-md border bg-background px-2 text-sm text-foreground" value={step === undefined ? '' : to} onChange={e => setTo(e.target.value)}>
                  <option value="">The whole team</option>
                  {steps.map((_, i) => <option key={i} value={i}>Only {botName(s, i)}</option>)}
                </select>
              </label>
            )}
            {voice.phase === 'recording' && <span role="status" className="text-xs text-muted-foreground">{autoSend() ? 'Listening. Sends when you stop talking' : 'Listening. Press Send when you are done'}</span>}
            <Button type="button" size="icon-sm" variant={voice.phase === 'recording' ? 'destructive' : 'ghost'} className="ms-auto" aria-label={voice.phase === 'recording' ? 'Stop and write it down' : 'Dictate'} aria-pressed={voice.phase === 'recording'} title={voice.phase === 'recording' ? 'Stop and only write it down, to change it first' : 'Say it instead of typing'}
              disabled={voice.phase === 'transcribing' || (voice.phase === 'idle' && (!!s.runId || !complete))} onClick={() => void voice.toggle('dictate')}>{voice.phase === 'transcribing' ? <Loader2 className="size-4 animate-spin motion-reduce:animate-none" /> : <Mic className="size-4" />}</Button>
            <Button type="submit" size="sm" disabled={voice.phase !== 'recording' && (!text.trim() || busy || !!s.runId)}><Send className="size-3.5" />Send</Button>
          </div>
        </div>
      </form>
      {setup && <SpeechSetupDialog onClose={() => setSetup(false)} />}
    </>
  )
}

function Start({ onPick }: { onPick: (e?: Example) => void }) {
  return (
    <div className="space-y-5">
      <div>
        <h1 className="text-xl font-semibold">New bot or team</h1>
        <p className="mt-1 text-sm text-muted-foreground">A bot does one job. Bots in a team work one after another, and each one reads what the others wrote.</p>
      </div>
      <Button onClick={() => onPick()}><Plus className="size-4" />Write my own</Button>
      <section aria-labelledby="bot-examples" className="space-y-2">
        <h2 id="bot-examples" className="text-sm font-medium">Or start with an example</h2>
        <ul className="divide-y rounded-md border">
          {EXAMPLES.map(e => (
            <li key={e.name} className="flex flex-col gap-2 p-3 sm:flex-row sm:items-center">
              <div className="min-w-0 flex-1">
                <p className="text-sm font-medium">{e.name}</p>
                <p className="mt-0.5 text-xs text-muted-foreground">{e.description}</p>
              </div>
              <Button size="sm" variant="outline" className="self-start sm:self-auto" aria-label={`Use the example ${e.name}`} onClick={() => onPick(e)}>Use this</Button>
            </li>
          ))}
        </ul>
      </section>
    </div>
  )
}

type View = { at: 'chat' } | { at: 'start' } | { at: 'form'; example?: Example; edit?: Schedule } | { at: 'steps'; runId: string }

export default function BotsPage() {
  const qc = useQueryClient()
  const side = useSideWidth('bots.list.width', 256)
  const models = useJobModels()
  const { data, isLoading, isError, refetch } = useQuery({ queryKey: ['schedules'], queryFn: listSchedules, refetchInterval: 3000, staleTime: 0 })
  const { data: recipes } = useQuery({ queryKey: ['recipes'], queryFn: listRecipes })
  const [open, setOpen] = useState(() => localStorage.getItem(KEY))
  const [view, setView] = useState<View>({ at: 'chat' })
  const list = (data ?? []).filter(s => s.steps)
  const s = list.find(x => x.id === open)
  const refresh = () => Promise.all([qc.invalidateQueries({ queryKey: ['schedules'] }), qc.invalidateQueries({ queryKey: ['team-chat'] })])
  const show = (id: string | null) => { if (id) localStorage.setItem(KEY, id); else localStorage.removeItem(KEY); setOpen(id); setView({ at: 'chat' }) }
  const saved = async (made: Schedule, run: boolean) => {
    void qc.invalidateQueries({ queryKey: ['recipes'] })
    if (run) await runScheduleNow(made.id).catch(e => toast.error(errorText(e, 'Could not start it')))
    await refresh()
    show(made.id)
  }
  // On a phone the list and the open one take turns.
  const inside = view.at !== 'chat' || !!s
  const start = view.at === 'start' || (view.at === 'chat' && !s)
  return (
    <div className="flex min-h-0 flex-1 overflow-hidden">
      <nav aria-label="Bots and teams" style={{ '--side': `${side.width}px` } as React.CSSProperties} className={`w-full shrink-0 flex-col gap-2 p-2 md:flex md:w-(--side) md:max-w-[40vw] md:border-e ${inside ? 'hidden' : 'flex'}`}>
        <Button size="sm" variant="outline" onClick={() => setView({ at: 'start' })}><Plus className="size-4" />New bot or team</Button>
        {isLoading && <p className="px-2 py-1 text-xs text-muted-foreground">Loading…</p>}
        {isError && <p role="alert" className="px-2 py-1 text-xs text-destructive">Could not load your bots. <button className="underline" onClick={() => void refetch()}>Retry</button></p>}
        {data && list.length === 0 && <p className="px-2 py-1 text-xs text-muted-foreground">No bots yet.</p>}
        <ul className="min-h-0 flex-1 space-y-0.5 overflow-y-auto">
          {list.map(x => {
            const current = x.id === open && view.at !== 'start' && !(view.at === 'form' && !view.edit)
            return (
              <li key={x.id}>
                <button type="button" aria-current={current || undefined} title={x.name} onClick={() => show(x.id)}
                  className={`block w-full rounded-md px-2.5 py-2 text-start focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring ${current ? 'bg-muted' : 'hover:bg-muted/50'}`}>
                  <span className="block truncate text-sm font-medium">{x.name}</span>
                  <span className="mt-0.5 flex items-center gap-1.5 text-xs text-muted-foreground">
                    {(needsYou(x) || x.runId) && <span aria-hidden className={`size-2 shrink-0 rounded-full ${needsYou(x) ? 'bg-amber-500' : 'bg-primary motion-safe:animate-pulse'}`} />}
                    <span className={`truncate ${needsYou(x) ? 'font-medium text-foreground' : ''}`}>{shortStatus(x)}</span>
                  </span>
                </button>
              </li>
            )
          })}
        </ul>
      </nav>
      <SideHandle label="Resize the list of bots" side={side} />
      <div className={`min-w-0 flex-1 flex-col md:flex ${inside ? 'flex' : 'hidden'}`}>
        {view.at === 'steps'
          ? <AgentPanel key={view.runId} model="auto" mode="" onSaved={() => {}} attach={{ runId: view.runId }} backLabel="Back to the chat" onBack={() => { setView({ at: 'chat' }); void refresh() }} />
          : view.at === 'form' || start ? (
            <div className="min-h-0 flex-1 overflow-y-auto">
              <div className="mx-auto max-w-3xl space-y-4 px-4 py-6">
                <Button size="sm" variant="ghost" className="-ms-2 md:hidden" onClick={() => setView({ at: 'chat' })}><ArrowLeft className="size-4" />Back</Button>
                {view.at === 'form' && recipes ? (
                  <>
                    <h1 className="text-xl font-semibold">{view.edit ? `Edit ${view.edit.name}` : view.example?.name ?? 'New bot or team'}</h1>
                    <ScheduleForm key={view.edit?.id ?? view.example?.name ?? 'own'} team edit={view.edit} example={view.example} recipes={recipes} models={models}
                      onSaved={(made, run) => void saved(made, run)} onCancel={() => setView({ at: view.edit ? 'chat' : 'start' })} />
                  </>
                ) : isLoading ? null : <Start onPick={example => setView({ at: 'form', example })} />}
              </div>
            </div>
          ) : s && <Chat key={s.id} s={s} models={models} refresh={refresh} onBack={() => show(null)} onEdit={() => setView({ at: 'form', edit: s })} onSteps={() => { if (s.runId) setView({ at: 'steps', runId: s.runId }) }} />}
      </div>
    </div>
  )
}
