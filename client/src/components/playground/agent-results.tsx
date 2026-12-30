import { useEffect, useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { CircleAlert, Eye, Loader2, Paperclip, Pencil, WandSparkles } from 'lucide-react'
import { FileIcon } from '@/components/attachments/file-icon'
import { ImageLightbox } from '@/components/attachments/image-lightbox'
import { Button } from '@/components/ui/button'
import { agentMedia, getAgentResults, isActive, judgeAgentResult, type AgentFile, type AgentResult, type AgentRun } from '@/lib/agent'
import { toast } from '@/lib/toast'

/** A file from the server as an address the page can show. The session travels in a header, so a plain src cannot load it. */
function useMedia(path: string | null) {
  const { data: blob, isError } = useQuery({ queryKey: ['agent-media', path], queryFn: () => agentMedia(path!), enabled: !!path, staleTime: Infinity, gcTime: 60_000, retry: 1 })
  const [url, setUrl] = useState<string | null>(null)
  useEffect(() => {
    if (!blob) return
    const made = URL.createObjectURL(blob)
    // The address has to be made and given back together, or the browser keeps the whole clip in memory.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setUrl(made)
    return () => { URL.revokeObjectURL(made); setUrl(null) }
  }, [blob])
  return { url, isError }
}

const filePath = (f: AgentFile) => `/api/agent/files/${f.id}`

function SentFile({ file }: { file: AgentFile }) {
  const { url } = useMedia(file.kind === 'image' ? filePath(file) : null)
  const [open, setOpen] = useState(false)
  if (url) {
    return (
      <>
        <button type="button" aria-label={`Open ${file.name}`} onClick={() => setOpen(true)} className="overflow-hidden rounded-xl focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
          <img src={url} alt="" className="max-h-40 max-w-48 object-cover" />
        </button>
        {open && <ImageLightbox items={[{ src: url, label: file.name }]} start={0} onClose={() => setOpen(false)} />}
      </>
    )
  }
  return (
    <span className="flex max-w-56 items-center gap-2 rounded-xl border bg-card px-3 py-2 text-xs">
      <FileIcon kind={file.kind} className="size-4 shrink-0 text-muted-foreground" /><span className="truncate" title={file.name}>{file.name}</span>
    </span>
  )
}

/** What the person attached to a message. */
export function SentFiles({ files }: { files?: AgentFile[] }) {
  if (!files?.length) return null
  return <div className="flex flex-wrap justify-end gap-2">{files.map(f => <SentFile key={f.id} file={f} />)}</div>
}

function Result({ run, result, onPick, onFix }: { run: AgentRun; result: AgentResult; onPick?: (file: File, change: boolean) => void; onFix?: (problems: string[]) => void }) {
  const qc = useQueryClient()
  const path = result.state === 'done' ? `/api/agent/runs/${run.id}/results/${result.n}/file` : null
  const { url, isError } = useMedia(path)
  const [open, setOpen] = useState(false)
  const what = result.kind === 'video' ? 'clip' : 'photo'
  const pick = async (change: boolean) => {
    try {
      const blob = await qc.fetchQuery({ queryKey: ['agent-media', path], queryFn: () => agentMedia(path!), staleTime: Infinity })
      onPick!(new File([blob], result.name ?? what, { type: blob.type }), change)
      // Best effort: learning from it must not get in the way of the work.
      judgeAgentResult(run.id, result.n, change ? 'changed' : 'used').catch(() => {})
    } catch (e) { toast.error(e instanceof Error ? e.message : `Could not open the ${what}`) }
  }
  if (result.state !== 'done' || isError) {
    const waiting = result.state === 'waiting'
    return (
      <li role="status" className="flex items-start gap-2 rounded-xl border bg-card px-3.5 py-3 text-sm text-muted-foreground">
        {waiting ? <Loader2 className="mt-0.5 size-4 shrink-0 animate-spin motion-reduce:animate-none" aria-hidden /> : <CircleAlert className="mt-0.5 size-4 shrink-0 text-destructive" aria-hidden />}
        <span className="min-w-0 break-words">{waiting ? 'Being made. It appears here when it is ready.' : isError ? `${result.name} is no longer on this PC.` : `It could not be made: ${result.error}`}</span>
      </li>
    )
  }
  return (
    <li className="overflow-hidden rounded-xl border bg-card">
      {!url ? <div className="aspect-video animate-pulse bg-muted motion-reduce:animate-none" role="status" aria-label={`Loading the ${what}`} />
        : result.kind === 'video' ? <video src={url} controls playsInline aria-label={result.name} className="max-h-[26rem] w-full bg-black" />
          : (
            <button type="button" aria-label={`Open ${result.name}`} onClick={() => setOpen(true)} className="block w-full focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring">
              <img src={url} alt={result.name} className="mx-auto max-h-[26rem] object-contain" />
            </button>
          )}
      {(result.review?.state === 'looking' || result.review?.problems) && (
        <div role="status" className="flex items-start gap-2 border-b px-3.5 py-2.5 text-xs">
          <Eye className="mt-0.5 size-3.5 shrink-0 text-muted-foreground" aria-hidden />
          {result.review.state === 'looking' ? <span className="text-muted-foreground">Your local model is checking it for mistakes…</span>
            : result.review.problems?.length ? (
              <div className="min-w-0 flex-1 space-y-2">
                <p className="font-medium">What looks wrong</p>
                <ul className="list-disc space-y-1 ps-4 break-words text-muted-foreground">{result.review.problems.map(p => <li key={p}>{p}</li>)}</ul>
                {onFix && <Button size="sm" className="pointer-coarse:h-11" title="Writes the next message for you to check and send" onClick={() => onFix(result.review!.problems!)}><WandSparkles className="size-3.5" aria-hidden />Fix this</Button>}
              </div>
            ) : <span className="text-muted-foreground">Checked: no visible mistakes.</span>}
        </div>
      )}
      <div className="flex flex-wrap items-center gap-2 p-2">
        <span className="min-w-0 flex-1 truncate px-1.5 text-xs text-muted-foreground" title={result.name}>{result.model || result.name}</span>
        {onPick && (
          <>
            <Button size="sm" variant="outline" className="pointer-coarse:h-11" title={`Add this ${what} to your next message`} onClick={() => void pick(false)}><Paperclip className="size-3.5" aria-hidden />Use this</Button>
            <Button size="sm" variant="outline" className="pointer-coarse:h-11" title="Say what should be different" onClick={() => void pick(true)}><Pencil className="size-3.5" aria-hidden />Change it</Button>
          </>
        )}
      </div>
      {open && url && <ImageLightbox items={[{ src: url, label: result.name ?? what }]} start={0} onClose={() => setOpen(false)} />}
    </li>
  )
}

/** Photos and clips an extension made for this message. A render can end long after the agent has answered, so it keeps asking. */
export function AgentResults({ run, onPick, onFix }: { run: AgentRun; onPick?: (file: File, change: boolean) => void; onFix?: (problems: string[]) => void }) {
  const tried = run.steps.filter(s => s.tool?.startsWith('ext_') && s.status === 'done').length
  const { data } = useQuery({
    queryKey: ['agent-results', run.id, tried],
    queryFn: () => getAgentResults(run.id),
    enabled: tried > 0,
    placeholderData: prev => prev,
    refetchInterval: q => (isActive(run.status) || q.state.data?.results?.some(r => r.state === 'waiting' || r.review?.state === 'looking') ? 5000 : false),
  })
  const results = data?.results ?? []
  if (!results.length) return null
  return <ul aria-label="Made for you" className={`grid gap-3 ${results.length > 1 ? 'sm:grid-cols-2' : ''}`}>{results.map(r => <Result key={r.n} run={run} result={r} onPick={onPick} onFix={onFix} />)}</ul>
}
