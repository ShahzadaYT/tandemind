import { Link } from 'react-router-dom'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Cloud, Cpu, Loader2 } from 'lucide-react'
import { Button, buttonVariants } from '@/components/ui/button'
import { apiFetch } from '@/lib/api'
import { toast } from '@/lib/toast'

// What a person sees before their first message, in Chat and in Agent: whether there is
// anything to answer them (with a one-click fix if not), and the one choice worth making.

interface Status { cloudKeys?: number; routePref?: string; defaultMode?: string }
interface Setup { models?: { installed?: unknown[] } }

function useReadiness() {
  const status = useQuery({ queryKey: ['local-status'], queryFn: () => apiFetch<Status>('/api/local/status') })
  const setup = useQuery({ queryKey: ['setup'], queryFn: () => apiFetch<Setup>('/api/setup') })
  const installed = setup.data?.models?.installed
  const known = typeof status.data?.cloudKeys === 'number' && Array.isArray(installed)
  return { status: status.data, nothing: known && status.data!.cloudKeys === 0 && installed!.length === 0, known }
}

/** Shown only when there is no model at all: the two ways to get one, each one click. */
export function GetAModel() {
  const qc = useQueryClient()
  const { nothing } = useReadiness()
  const free = useMutation({
    mutationFn: () => apiFetch('/api/local/free-cloud', { method: 'POST' }),
    onSuccess: () => { void qc.invalidateQueries(); toast.success('Free cloud models are ready') },
  })
  if (!nothing) return null
  return (
    <section aria-label="Get a model" className="w-full rounded-2xl border border-primary/30 bg-primary/5 p-5 text-center">
      <h3 className="text-sm font-semibold">First, give me a model to think with</h3>
      <p className="mx-auto mt-1 max-w-md text-xs text-muted-foreground text-pretty">Free cloud models work in about five seconds, with no account. They can log what you send. A model on your PC is private but is a download first.</p>
      <div className="mt-4 flex flex-wrap justify-center gap-2">
        <Button size="sm" disabled={free.isPending} onClick={() => free.mutate()}>
          {free.isPending ? <Loader2 className="size-4 animate-spin motion-reduce:animate-none" aria-hidden /> : <Cloud className="size-4" aria-hidden />}
          Use free cloud models
        </Button>
        <Link to="/models/local" className={buttonVariants({ variant: 'outline', size: 'sm' })}><Cpu className="size-4" aria-hidden />Use a model on this PC</Link>
      </div>
    </section>
  )
}
