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
      {waiting.length > 0 && <section className="space-y-2"><h3 className="text-sm font-medium">Waiting for your yes ({waiting.length})</h3>{list(waiting)}</section>}
      <section className="space-y-2">
        {data.memories.length > 8 && <Input type="search" value={find} onChange={e => setFind(e.target.value)} aria-label="Search the memory" placeholder="Search" />}
        {kept.length > 0 ? list(kept) : <p className="rounded-xl border border-dashed p-6 text-center text-[13px] text-muted-foreground">{find ? 'Nothing matches.' : 'Nothing saved yet. Type "Remember that ..." in a chat, or let the agent learn as it works.'}</p>}
      </section>
    </div>
  )
}
