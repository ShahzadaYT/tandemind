import { useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { Check, Pin, PinOff, Trash2 } from 'lucide-react'
import { ConfirmButton } from '@/components/confirm-button'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Switch } from '@/components/ui/switch'
import { apiFetch } from '@/lib/api'
import { toast } from '@/lib/toast'

interface Memory { id: number; kind: string; text: string; scope: string | null; status: 'active' | 'proposed'; pinned: boolean; evidence: string | null; uses: number }
const KIND: Record<string, string> = { fact: 'Fact', preference: 'Taste', correction: 'Rule', capability: 'Can do', built: 'Built', lesson: 'Lesson' }

interface ProjectFile { id: string; folder: string; text: string; updatedAt: number }

/** The files Tandemind writes for itself, one for each folder it worked in. */
function ProjectFiles() {
  const qc = useQueryClient()
  const { data } = useQuery({ queryKey: ['memory-files'], queryFn: () => apiFetch<{ files: ProjectFile[] }>('/api/memory/files') })
  const [draft, setDraft] = useState<{ id: string; text: string } | null>(null)
  const act = (id: string, method: string, body?: unknown) => apiFetch(`/api/memory/files/${encodeURIComponent(id)}`, { method, ...(body ? { body: JSON.stringify(body) } : {}) })
    .then(() => { setDraft(null); return qc.invalidateQueries({ queryKey: ['memory-files'] }) }, err => { toast.error((err as Error).message) })
  if (!data?.files?.length) return null
  return (
    <section className="space-y-2">
      <div><h3 className="text-sm font-medium">Project files</h3><p className="mt-0.5 text-[13px] text-muted-foreground">Tandemind writes one for each folder it works in, and reads it before the next job there. They stay on this PC.</p></div>
      <ul className="divide-y rounded-xl border">
        {data.files.map(f => (
          <li key={f.id} className="p-3">
            <div className="flex items-center gap-2">
              <p className="min-w-0 flex-1 break-all text-sm">{f.folder}</p>
              <Button size="xs" variant="outline" aria-expanded={draft?.id === f.id} aria-label={`${draft?.id === f.id ? 'Close' : 'Open'} the file of ${f.folder}`} onClick={() => setDraft(draft?.id === f.id ? null : { id: f.id, text: f.text })}>{draft?.id === f.id ? 'Close' : 'Open'}</Button>
              <ConfirmButton size="xs" aria-label={`Delete the file of ${f.folder}`} title="Delete" onConfirm={() => { void act(f.id, 'DELETE') }}><Trash2 className="size-3.5" /></ConfirmButton>
            </div>
            {draft?.id === f.id && (
              <div className="mt-3 space-y-2">
                <textarea className="min-h-64 w-full resize-y rounded-lg border bg-background p-3 font-mono text-xs leading-relaxed focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring" aria-label={`Project file of ${f.folder}`} maxLength={20000} value={draft.text} onChange={e => setDraft({ id: f.id, text: e.target.value })} />
                <Button size="sm" disabled={!draft.text.trim() || draft.text === f.text} onClick={() => void act(f.id, 'PUT', { text: draft.text })}>Save</Button>
              </div>
            )}
          </li>
        ))}
      </ul>
    </section>
  )
}

/** Agent > Memory: everything Tandemind keeps between chats. Kept on this PC; the person has the last word. */
export function MemoryPanel() {
  const qc = useQueryClient()
  const { data, isLoading, isError, refetch } = useQuery({ queryKey: ['memory'], queryFn: () => apiFetch<{ on: boolean; memories: Memory[] }>('/api/memory') })
  const [text, setText] = useState('')
  const [find, setFind] = useState('')
  const act = (path: string, method: string, body?: unknown) => apiFetch(`/api/memory${path}`, { method, ...(body ? { body: JSON.stringify(body) } : {}) })
    .then(() => qc.invalidateQueries({ queryKey: ['memory'] }).then(() => true), err => { toast.error((err as Error).message); return false })

  if (isLoading) return <p className="text-sm text-muted-foreground">Loading…</p>
  if (isError || !data) return <p role="alert" className="text-sm text-destructive">Could not load the memory. <button className="underline" onClick={() => void refetch()}>Retry</button></p>
  const shown = data.memories.filter(m => `${m.text} ${m.scope ?? ''}`.toLowerCase().includes(find.trim().toLowerCase()))
  const list = (rows: Memory[]) => (
    <ul className="divide-y rounded-xl border">
      {rows.map(m => (
        <li key={m.id} className="flex items-start gap-2 p-3">
          <div className="min-w-0 flex-1">
            <p className="break-words text-sm">{m.text}</p>
            <p className="mt-0.5 break-all text-xs text-muted-foreground">{[KIND[m.kind] ?? m.kind, m.scope, m.evidence, m.uses > 0 && `used ${m.uses} time${m.uses === 1 ? '' : 's'}`].filter(Boolean).join(' · ')}</p>
          </div>
          {m.status === 'proposed'
            ? <Button size="sm" onClick={() => void act(`/${m.id}`, 'PATCH', { status: 'active' })}><Check className="size-4" />Keep</Button>
            : <Button size="icon-sm" variant="ghost" aria-pressed={m.pinned} aria-label={m.pinned ? 'Stop using it in every chat' : 'Use it in every chat'} title={m.pinned ? 'Used in every chat. Click to stop' : 'Use it in every chat'} onClick={() => void act(`/${m.id}`, 'PATCH', { pinned: !m.pinned })}>{m.pinned ? <PinOff className="size-4" /> : <Pin className="size-4" />}</Button>}
          <ConfirmButton size="xs" aria-label={`Forget: ${m.text.slice(0, 60)}`} title="Forget" onConfirm={() => { void act(`/${m.id}`, "DELETE") }}><Trash2 className="size-3.5" /></ConfirmButton>
        </li>
      ))}
    </ul>
  )
  const waiting = shown.filter(m => m.status === 'proposed')
  const kept = shown.filter(m => m.status === 'active')
  return (
    <div className="space-y-6">
      <div className="flex items-start justify-between gap-4">
        <div><h2 className="text-base font-medium">Memory</h2><p className="mt-0.5 text-[13px] text-muted-foreground">What Tandemind learned in earlier work. It stays on this PC, and private chats are never saved.</p></div>
        <Switch aria-label="Use memory" checked={data.on} onCheckedChange={on => void act('/on', 'PUT', { on })} />
      </div>
      <form className="flex gap-2" onSubmit={e => { e.preventDefault(); if (text.trim()) void act('', 'POST', { text: text.trim() }).then(ok => { if (ok) setText('') }) }}>
        <Input value={text} onChange={e => setText(e.target.value)} aria-label="Something to remember" placeholder="Something to remember" maxLength={600} />
        <Button type="submit" disabled={!text.trim()}>Remember</Button>
      </form>
      <ProjectFiles />
      {waiting.length > 0 && <section className="space-y-2"><h3 className="text-sm font-medium">Waiting for your yes ({waiting.length})</h3>{list(waiting)}</section>}
      <section className="space-y-2">
        {data.memories.length > 8 && <Input type="search" value={find} onChange={e => setFind(e.target.value)} aria-label="Search the memory" placeholder="Search" />}
        {kept.length > 0 ? list(kept) : <p className="rounded-xl border border-dashed p-6 text-center text-[13px] text-muted-foreground">{find ? 'Nothing matches.' : 'Nothing saved yet. Type "Remember that ..." in a chat, or let the agent learn as it works.'}</p>}
      </section>
    </div>
  )
}
