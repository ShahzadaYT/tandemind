import { useEffect, useRef, useState } from 'react'
import { MAX_ATTACHMENTS, ingest, type Staged } from '@/lib/chat-files'
import { toast } from '@/lib/toast'

// Not crypto.randomUUID: browsers leave that out on a plain http address, such as this app opened from a phone.
let staged = 0

/** Files for the next message. Each is read by the server as soon as it is added. keep: the server also holds on to the file itself (the Agent hands it on to other programs). here: a Private chat, so speech in them is written out on this PC only. */
export function useStagedFiles(target: 'local' | 'cloud', keep = false, here = false) {
  const [files, setFiles] = useState<Staged[]>([])
  const now = useRef<Staged[]>([])
  const set = (next: Staged[]) => { now.current = next; setFiles(next) }
  const drop = (gone: Staged[]) => gone.forEach(f => { f.abort.abort(); if (f.preview) URL.revokeObjectURL(f.preview) })
  useEffect(() => () => drop(now.current), [])
  const remove = (id: string) => { drop(now.current.filter(f => f.id === id)); set(now.current.filter(f => f.id !== id)) }
  return {
    files,
    remove,
    clear: () => { drop(now.current); set([]) },
    add: (picked: File[]) => {
      const room = MAX_ATTACHMENTS - now.current.length
      if (picked.length > room) toast.info(`A message can carry ${MAX_ATTACHMENTS} files. ${room > 0 ? `Only the first ${room} were added.` : 'Remove one first.'}`)
      for (const file of picked.slice(0, Math.max(0, room))) {
        const item: Staged = { id: `f${++staged}`, name: file.name, size: file.size, abort: new AbortController(), ...(file.type.startsWith('image/') ? { preview: URL.createObjectURL(file) } : {}) }
        set([...now.current, item])
        ingest(file, target, item.abort.signal, keep, here).then(done => {
          done.warnings?.forEach(w => toast.info(w))
          set(now.current.map(f => (f.id === item.id ? { ...f, file: done } : f)))
        }).catch(err => { if (!item.abort.signal.aborted) { toast.error((err as Error).message); remove(item.id) } })
      }
    },
  }
}
