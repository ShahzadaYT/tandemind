import { Bot, FileText, Film, Mic, type LucideIcon } from 'lucide-react'
import { GetAModel } from '@/components/playground/start-panel'
import { modelTitle } from '@/lib/model-title'
import type { ChatModels } from '@/hooks/use-chat-models'

function hello(hour = new Date().getHours()) {
  return hour < 5 ? 'Working late?' : hour < 12 ? 'Good morning' : hour < 18 ? 'Good afternoon' : 'Good evening'
}

/** The empty chat: whether a model is ready, and four things to start with. */
export function ChatWelcome({ models, onLook, onVoiceSearch, onSummarize, onAgent }: { models: ChatModels; onLook: () => void; onVoiceSearch: () => void; onSummarize: () => void; onAgent: () => void }) {
  const s = models.engine?.state
  const name = s?.model ? modelTitle(s.model.name) : 'Your model'
  const status = !s ? '' : s.status === 'ready' ? `${name} is ready` : s.status === 'loading' ? `${name} is loading` : s.status === 'error' ? 'The model did not start. Open Models to see why' : models.target === 'local' ? 'Your model loads with your first message' : 'Cloud models answer'
  const more = [s?.status === 'ready' && s.model?.hasVision && 'Vision on', models.localOnly && 'Stays on this PC'].filter(Boolean)
  const starts: { icon: LucideIcon; title: string; text: string; go: () => void }[] = [
    { icon: Film, title: 'Look at a photo or video', text: 'Ask what is in it', go: onLook },
    { icon: Mic, title: 'Search the web by voice', text: 'Ask out loud, get sources', go: onVoiceSearch },
    { icon: FileText, title: 'Summarize a document', text: 'PDF, Word, slides or a sheet', go: onSummarize },
    { icon: Bot, title: 'Start an agent task', text: 'It works in a folder you pick', go: onAgent },
  ]
  return (
    <div className="grid min-h-full place-items-center">
      <div className="flex w-full max-w-[740px] flex-col items-center gap-8 py-6">
        <div className="text-center">
          <h1 className="text-3xl font-semibold tracking-tight sm:text-4xl">{hello()}</h1>
          <p className="mt-2 text-base text-muted-foreground">What are we working on?</p>
          {status && (
            <p className="mt-5 inline-flex max-w-full items-center gap-2 rounded-full border bg-card px-3.5 py-1.5 text-[13px]">
              <span aria-hidden className={`size-2 shrink-0 rounded-full ${s!.status === 'ready' ? 'bg-emerald-500' : s!.status === 'loading' ? 'animate-pulse bg-amber-500 motion-reduce:animate-none' : s!.status === 'error' ? 'bg-destructive' : 'bg-muted-foreground/40'}`} />
              <span className="truncate">{[status, ...more].join(' · ')}</span>
            </p>
          )}
        </div>
        <GetAModel />
        <ul className="grid w-full grid-cols-1 gap-2.5 min-[440px]:grid-cols-2" aria-label="Ways to start">
          {starts.map(x => (
            <li key={x.title}>
              <button type="button" onClick={x.go} className="flex w-full items-center gap-3.5 rounded-2xl border bg-card p-3.5 text-start transition-colors hover:border-primary/40 hover:bg-muted/50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
                <x.icon className="size-5 shrink-0 text-primary" aria-hidden />
                <span className="min-w-0"><span className="block text-sm font-medium">{x.title}</span><span className="block text-xs text-muted-foreground">{x.text}</span></span>
              </button>
            </li>
          ))}
        </ul>
      </div>
    </div>
  )
}
