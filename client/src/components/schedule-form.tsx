import { useRef, useState, type MouseEvent } from 'react'
import { ArrowDown, ArrowUp, Plus } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Switch } from '@/components/ui/switch'
import { Textarea } from '@/components/ui/textarea'
import { ChooseFolderButton } from '@/components/choose-folder-button'
import { StartWithWindows } from '@/components/start-with-windows'
import { ANY_CLOUD, type JobModel } from '@/hooks/use-job-models'
import { addRecipe, extractParams, type Recipe } from '@/lib/recipes'
import { FOLDER_KEY } from '@/lib/agent'
import type { Example } from '@/lib/bot-examples'
import { DAYS, addSchedule, addTeam, updateTeam, type Schedule, type TeamStep, type When } from '@/lib/schedules'

// The form behind Agent > Scheduled (one recipe on a timer) and Bots (one bot,
// or several that work one after another).

const select = 'h-9 w-full rounded-md border bg-background px-2 text-sm'

const MAX_BOTS = 6

type Model = JobModel
type Bot = { key: number; recipeId: string; values: Record<string, string>; note: string; model: string; /** the job written here, for a bot without a recipe */ job: Job }
/** `from`: the recipe it was changed from, for its mode, skills and extensions */
type Job = { name: string; prompt: string; allowWeb: boolean; from?: Recipe; /** from an example: the fields to fill in show first */ folded?: boolean }

let nextKey = 0
/** Picked instead of a recipe: the job is typed in the form and saved as a recipe with the team. */
const WRITE = 'new:write'
const newBot = (recipeId = WRITE): Bot => ({ key: nextKey++, recipeId, values: {}, note: '', model: '', job: { name: '', prompt: '', allowWeb: false } })
const recipeOf = (recipes: Recipe[], b: Bot): Recipe => recipes.find(r => r.id === b.recipeId)
  ?? { ...b.job.from, id: WRITE, name: b.job.name.trim(), description: '', prompt: b.job.prompt.trim(), folder: '', allowWeb: b.job.allowWeb, maxSteps: b.job.from?.maxSteps ?? 20, params: extractParams(b.job.prompt) }
const filled = (recipes: Recipe[], b: Bot) => { const r = recipeOf(recipes, b); return !!r.name && !!r.prompt && r.params.every(p => (b.values[p] ?? '').trim()) }
const toStep = (b: Bot): TeamStep => ({ recipeId: b.recipeId, values: b.values, ...(b.note.trim() ? { note: b.note.trim() } : {}), ...(b.model ? { model: b.model } : {}) })

const isCloud = (models: Model[], id: string) => id === ANY_CLOUD || models.some(m => m.cloud && m.value === id)

function ModelSelect({ label, value, set, models, mixed }: { label: string; value: string; set: (model: string) => void; models: Model[]; mixed?: boolean }) {
  const cloud = models.filter(m => m.cloud)
  const here = models.filter(m => !m.cloud)
  const option = (m: Model) => <option key={m.value} value={m.value}>{m.label}{m.dead ? ' (did not answer last time)' : ''}</option>
  return (
    <label className="block space-y-1"><span className="text-sm font-medium">{label}</span>
      <select className={select} value={mixed ? 'mixed' : value} onChange={e => set(e.target.value)}>
        {mixed && <option value="mixed" disabled>Different per bot</option>}
        <option value="">Same as the app</option>
        {here.length > 0 && <optgroup label="On this PC">{here.map(option)}</optgroup>}
        {cloud.length > 0 && <optgroup label="Cloud"><option value={ANY_CLOUD}>Best cloud model (picked for you)</option>{cloud.map(option)}</optgroup>}
      </select>
    </label>
  )
}

const HINTS: Record<string, string> = {
  topic: 'For example: new AI models',
  channel: 'For example: friendly AI news for beginners',
  length: 'For example: 8 minutes',
}

/** The recipe, what it asks for and the model: the same for a schedule and for each bot of a team. */
function BotFields({ bot, set, recipes, models, note, solo, focus }: { bot: Bot; set: (b: Bot) => void; recipes: Recipe[]; models: Model[]; note?: boolean; /** the only bot: it has the name at the top */ solo?: boolean; focus?: boolean }) {
  const job = (
    <>
      <label className="block space-y-1"><span className="text-sm font-medium">What should it do?</span>
        <Textarea rows={note && !solo ? 6 : 4} maxLength={8000} value={bot.job.prompt} onChange={e => set({ ...bot, job: { ...bot.job, prompt: e.target.value } })} placeholder="For example: Find the five best posts about AI from today and tell me why each one matters." />
        <span className="block text-xs text-muted-foreground">A word in {'{braces}'}, like {'{topic}'}, becomes a field to fill in.</span>
      </label>
      <label className="flex items-center gap-2 text-sm"><Switch checked={bot.job.allowWeb} aria-label="It may search the web" onCheckedChange={allowWeb => set({ ...bot, job: { ...bot.job, allowWeb } })} />It may search the web</label>
    </>
  )
  return (
    <>
      {!bot.job.folded && <label className="block space-y-1"><span className="text-sm font-medium">{note ? 'Its job' : 'Recipe'}</span>
        <select autoFocus={focus} className={select} value={bot.recipeId} onChange={e => set({ ...bot, recipeId: e.target.value, values: {} })}>
          {note && <option value={WRITE}>Write the job here</option>}
          {recipes.map(r => <option key={r.id} value={r.id}>{note ? `Recipe: ${r.name}` : r.name}</option>)}
        </select>
      </label>}
      {bot.recipeId === WRITE ? (
        <>
          {!solo && <label className="block space-y-1"><span className="text-sm font-medium">Bot name</span>
            <Input maxLength={60} value={bot.job.name} onChange={e => set({ ...bot, job: { ...bot.job, name: e.target.value } })} placeholder="For example: News finder" />
          </label>}
          {bot.job.folded ? <details><summary className="w-fit cursor-pointer rounded text-sm text-muted-foreground hover:text-foreground">Read or change its job</summary><div className="mt-2 space-y-3">{job}</div></details> : job}
        </>
      ) : note && (
        <Button type="button" size="xs" variant="outline" onClick={() => { const r = recipeOf(recipes, bot); set({ ...bot, recipeId: WRITE, job: { name: r.name, prompt: r.prompt, allowWeb: r.allowWeb, from: r } }) }}>Read or change its job</Button>
      )}
      {recipeOf(recipes, bot).params.map(p => (
        <label key={p} className="block space-y-1"><span className="text-sm font-medium">{p[0].toUpperCase() + p.slice(1).replace(/_/g, ' ')}</span>
          <Input placeholder={HINTS[p] ?? `Fills in {${p}} in the recipe`} value={bot.values[p] ?? ''} onChange={e => set({ ...bot, values: { ...bot.values, [p]: e.target.value } })} />
        </label>
      ))}
      {note && !solo && (
        <label className="block space-y-1"><span className="text-sm font-medium">Note for this bot <span className="font-normal text-muted-foreground">(optional)</span></span>
          <Input maxLength={1000} value={bot.note} onChange={e => set({ ...bot, note: e.target.value })} placeholder="For example: use the best idea from the report" />
        </label>
      )}
      <div className="space-y-1">
        <ModelSelect label="Model" value={bot.model} set={model => set({ ...bot, model })} models={models} />
        {isCloud(models, bot.model) && <p className="text-xs text-muted-foreground">It asks you before anything it read on this PC goes to this model.</p>}
      </div>
    </>
  )
}

type Timing = { every: When['every']; time: string; day: number; date: number; hours: number; at: string }
const local = (d: Date) => new Date(d.getTime() - d.getTimezoneOffset() * 60_000).toISOString().slice(0, 16)
const start = (): Timing => { const at = new Date(); at.setDate(at.getDate() + 1); at.setHours(9, 0, 0, 0); return { every: 'day', time: '09:00', day: 1, date: 1, hours: 6, at: local(at) } }
const toWhen = ({ every, time, day, date, hours, at }: Timing): When => {
  switch (every) {
    case 'never': return { every }
    case 'once': return { every, at }
    case 'hours': return { every, hours }
    case 'week': return { every, time, day }
    case 'month': return { every, time, date }
    default: return { every, time }
  }
}

function WhenFields({ value: v, set, byHand }: { value: Timing; set: (t: Timing) => void; byHand: boolean }) {
  return (
    <div className="grid gap-3 sm:grid-cols-2">
      <label className="block space-y-1"><span className="text-sm font-medium">Repeat</span>
        <select className={select} value={v.every} onChange={e => set({ ...v, every: e.target.value as When['every'] })}>
          {byHand && <option value="never">Only when I press Run now</option>}
          <option value="once">Once, at a time I pick</option>
          <option value="day">Every day</option>
          <option value="weekdays">Every weekday, Monday to Friday</option>
          <option value="week">Every week</option>
          <option value="month">Every month</option>
          <option value="hours">Every few hours</option>
        </select>
      </label>
      {v.every === 'week' && (
        <label className="block space-y-1"><span className="text-sm font-medium">Day</span>
          <select className={select} value={v.day} onChange={e => set({ ...v, day: Number(e.target.value) })}>
            {DAYS.map((d, i) => <option key={d} value={i}>{d}</option>)}
          </select>
        </label>
      )}
      {v.every === 'month' && (
        <label className="block space-y-1"><span className="text-sm font-medium">Day of the month</span>
          <Input type="number" min={1} max={31} value={v.date} onChange={e => set({ ...v, date: Math.min(31, Math.max(1, Math.round(Number(e.target.value)) || 1)) })} />
          {v.date > 28 && <span className="block text-xs text-muted-foreground">In a shorter month it runs on the last day.</span>}
        </label>
      )}
      {v.every === 'once' && (
        <label className="block space-y-1"><span className="text-sm font-medium">Date and time</span>
          <Input type="datetime-local" min={local(new Date())} value={v.at} onChange={e => set({ ...v, at: e.target.value })} />
        </label>
      )}
      {v.every === 'never' || v.every === 'once' ? null : v.every === 'hours' ? (
        <label className="block space-y-1"><span className="text-sm font-medium">Hours between runs</span>
          <Input type="number" min={1} max={168} value={v.hours} onChange={e => set({ ...v, hours: Math.min(168, Math.max(1, Math.round(Number(e.target.value)) || 1)) })} />
        </label>
      ) : (
        <label className="block space-y-1"><span className="text-sm font-medium">Time</span>
          <Input type="time" value={v.time} onChange={e => set({ ...v, time: e.target.value })} />
        </label>
      )}
    </div>
  )
}

/** The bots of an example, each with its job open to change. */
const exampleBots = (e: Example): Bot[] => e.bots.map(({ name, prompt, allowWeb = false, maxSteps = 12, values = {} }) => ({
  ...newBot(), values, job: { name, prompt, allowWeb, folded: true, from: { id: WRITE, name, description: `From the example team "${e.name}"`, prompt, folder: '', allowWeb, maxSteps, params: [] } },
}))

/** One recipe on a timer, or with `team` several that work one after another. */
export function ScheduleForm({ team, example, edit, recipes, models, onSaved, onCancel }: {
  team: boolean; example?: Example; edit?: Schedule; recipes: Recipe[]; models: Model[]; onSaved: (s: Schedule, run: boolean) => void; onCancel: () => void
}) {
  const [name, setName] = useState(example?.name ?? edit?.name ?? '')
  const [folder, setFolder] = useState(() => edit?.steps?.map(b => recipes.find(r => r.id === b.recipeId)?.folder).find(Boolean) ?? localStorage.getItem(FOLDER_KEY) ?? '')
  const [bots, setBots] = useState<Bot[]>(() => example ? exampleBots(example)
    : edit?.steps ? edit.steps.map(b => ({ ...newBot(recipes.some(r => r.id === b.recipeId) ? b.recipeId : WRITE), values: b.values, note: b.note ?? '', model: b.model ?? '' }))
    : [newBot(team ? WRITE : recipes[0].id)])
  const [timing, setTiming] = useState<Timing>(edit ? { ...start(), ...edit.when } : team ? { ...start(), every: 'never' } : start())
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const [added, setAdded] = useState(-1)
  const addButton = useRef<HTMLButtonElement>(null)
  /** Jobs already saved as recipes, so a second try does not save them twice. */
  const made = useRef(new Map<string, string>())
  const needsFolder = bots.some(b => b.recipeId === WRITE)
  /** One bot with its job typed here goes by the name at the top. */
  const named = bots.length === 1 && bots[0].recipeId === WRITE ? [{ ...bots[0], job: { ...bots[0].job, name } }] : bots
  const ready = named.every(b => filled(recipes, b)) && (timing.every === 'hours' || timing.every === 'never' || (timing.every === 'once' ? timing.at !== '' : timing.time !== '')) && (!team || !!name.trim()) && (!needsFolder || !!folder.trim())
  const set = (b: Bot) => setBots(all => all.map(x => (x.key === b.key ? b : x)))
  const move = (e: MouseEvent<HTMLButtonElement>, i: number, by: 1 | -1) => {
    const to = i + by
    if (to < 0 || to >= bots.length) return
    const next = [...bots]
    ;[next[i], next[to]] = [next[to], next[i]]
    setBots(next)
    // Moving the bot in the page drops the focus, so a second press would go nowhere.
    const button = e.currentTarget
    requestAnimationFrame(() => button.focus())
  }
  const real = async (b: Bot): Promise<Bot> => {
    if (b.recipeId !== WRITE) return b
    const { name, description, prompt, allowWeb, maxSteps, mode, skills, extensions } = recipeOf(recipes, b)
    const key = JSON.stringify([name, prompt, allowWeb, mode, skills, extensions, folder.trim()])
    if (!made.current.has(key)) {
      const same = recipes.find(r => r.name === name && r.prompt === prompt && r.allowWeb === allowWeb && JSON.stringify([r.mode, r.skills, r.extensions]) === JSON.stringify([mode, skills, extensions]) && r.folder === folder.trim())
      made.current.set(key, same?.id ?? (await addRecipe({ name, description, prompt, allowWeb, maxSteps, folder: folder.trim(), ...(mode ? { mode } : {}), ...(skills ? { skills } : {}), ...(extensions ? { extensions } : {}) })).id)
    }
    return { ...b, recipeId: made.current.get(key)! }
  }
  const save = async (run: boolean) => {
    setSaving(true); setError('')
    const when = toWhen(timing)
    try {
      const all: Bot[] = []
      for (const b of named) all.push(await real(b)) // one at a time: the recipes are one list
      onSaved(await (edit ? updateTeam(edit.id, { name: name.trim(), steps: all.map(toStep), when }) : team ? addTeam({ name: name.trim(), steps: all.map(toStep), when }) : addSchedule({ ...toStep(all[0]), when })), run)
    } catch (e) { setError(e instanceof Error ? e.message : 'Could not save'); setSaving(false) }
  }
  return (
    <form aria-label={edit ? `Edit ${edit.name}` : team ? 'New bot or team' : 'New schedule'} className={team ? 'space-y-4' : 'space-y-3 rounded-md border p-4'} onSubmit={e => { e.preventDefault(); if (ready && !saving) void save(team && !edit) }}>
      {team ? (
        <>
          <label className="block space-y-1"><span className="text-sm font-medium">{bots.length > 1 ? 'Team name' : 'Name'}</span>
            <Input autoFocus={!edit} maxLength={60} value={name} onChange={e => setName(e.target.value)} />
          </label>
          {bots.length > 1 && <ModelSelect label="Model for all bots" value={bots[0].model} mixed={bots.some(b => b.model !== bots[0].model)} models={models} set={model => setBots(bots.map(b => ({ ...b, model })))} />}
          <ol className="space-y-3">
            {bots.map((b, i) => {
              const who = [`bot ${i + 1}`, recipeOf(recipes, b).name].filter(Boolean).join(', ')
              return (
                <li key={b.key} className={bots.length > 1 ? 'space-y-3 rounded-md border p-3' : 'space-y-4'}>
                  {bots.length > 1 && <div className="flex items-center gap-1">
                    <span className="me-auto text-sm font-medium tabular-nums">Bot {i + 1}</span>
                    <Button type="button" size="icon-sm" variant="ghost" className="aria-disabled:opacity-40" aria-disabled={i === 0} aria-label={`Move up ${who}`} title="Move up" onClick={e => move(e, i, -1)}><ArrowUp className="size-4" /></Button>
                    <Button type="button" size="icon-sm" variant="ghost" className="aria-disabled:opacity-40" aria-disabled={i === bots.length - 1} aria-label={`Move down ${who}`} title="Move down" onClick={e => move(e, i, 1)}><ArrowDown className="size-4" /></Button>
                    <Button type="button" size="xs" variant="ghost" aria-label={`Remove ${who}`} onClick={() => { setBots(bots.filter(x => x !== b)); addButton.current?.focus() }}>Remove</Button>
                  </div>}
                  <BotFields bot={b} set={set} recipes={recipes} models={models} note solo={bots.length === 1} focus={b.key === added} />
                </li>
              )
            })}
          </ol>
          {needsFolder && (
            <div className="flex items-end gap-2">
              <label className="block min-w-0 flex-1 space-y-1"><span className="text-sm font-medium">Working folder</span>
                <Input className="font-mono text-xs" value={folder} onChange={e => setFolder(e.target.value)} spellCheck={false} placeholder="C:\Users\you\projects\notes" />
              </label>
              <ChooseFolderButton current={folder} onPick={setFolder} />
            </div>
          )}
          <Button ref={addButton} type="button" size="sm" variant="outline" className="aria-disabled:opacity-40" aria-disabled={bots.length >= MAX_BOTS}
            onClick={() => { if (bots.length >= MAX_BOTS) return; const b = newBot(); setAdded(b.key); setBots([...named, b]) }}><Plus className="size-4" />Add another bot</Button>
          <p className="text-xs text-muted-foreground">Bots work one after another, from top to bottom. Each one reads what the bots before it wrote.</p>
          {bots.length >= MAX_BOTS && <p className="text-xs text-muted-foreground">A team has at most {MAX_BOTS} bots.</p>}
        </>
      ) : <BotFields bot={bots[0]} set={set} recipes={recipes} models={models} focus />}
      <WhenFields value={timing} set={setTiming} byHand={team} />
      {team && timing.every !== 'never' && <StartWithWindows />}
      {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
      <div className="flex flex-wrap gap-2">
        <Button type="submit" size="sm" disabled={!ready || saving}>{saving ? 'Saving…' : edit ? 'Save changes' : team ? 'Save and run now' : 'Save schedule'}</Button>
        {team && !edit && <Button type="button" size="sm" variant="outline" disabled={!ready || saving} onClick={() => void save(false)}>Save only</Button>}
        <Button type="button" size="sm" variant="ghost" onClick={onCancel}>Cancel</Button>
      </div>
    </form>
  )
}
