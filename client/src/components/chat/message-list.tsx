import { useEffect, useRef, useState, type ReactNode } from 'react'
import { ArrowDown, ChevronRight, CircleAlert, Globe, Square, Volume2 } from 'lucide-react'
import { ImageLightbox, type LightboxItem } from '@/components/attachments/image-lightbox'
import { FileIcon } from '@/components/attachments/file-icon'
import { CopyButton } from '@/components/copy-button'
import { Markdown } from '@/components/markdown'
import { ModelMakerIcon } from '@/components/model-maker-icon'
import { PausedKeysBanner } from '@/components/paused-keys-banner'
import { ChatImage } from '@/components/playground/chat-image'
import { hostOf } from '@/lib/search'
import { SearchSources } from '@/components/playground/search-sources'
import { RouteLine } from '@/components/route-line'
import { useI18n } from '@/i18n'
import { ArtifactHostContext, type ArtifactHost } from '@/lib/artifact-host'
import { clock, describeFile } from '@/lib/chat-files'
import type { ChatMessage, FusionPanelEntry, WebSearchMeta } from '@/lib/playground-conversations'
import { Speaker, canSpeak } from '@/lib/tts'
import { toast } from '@/lib/toast'

// "platform/model", without doubling a provider the model id already carries.
const routeLabel = (p: { platform: string; model: string }) => (p.model.startsWith(`${p.platform}/`) ? p.model : `${p.platform}/${p.model}`)

/** Opens to its natural height without measuring; `inert` keeps closed links out of the tab order. */
function Collapse({ open, children }: { open: boolean; children: ReactNode }) {
  return (
    <div data-open={open} inert={!open} style={{ gridTemplateRows: open ? '1fr' : '0fr' }}
      className="grid transition-[grid-template-rows,opacity] duration-200 ease-out motion-reduce:transition-none data-[open=false]:opacity-0">
      <div className="min-h-0 overflow-hidden">{children}</div>
    </div>
  )
}

/** Open while it streams, tucked away once the answer starts, unless the person decided. */
function Trace({ label, startOpen, live, answerStarted, children }: { label: ReactNode; startOpen: boolean; live?: boolean; answerStarted: boolean; children: ReactNode }) {
  const [chosen, setChosen] = useState<boolean | null>(null)
  const open = chosen ?? ((startOpen || !!live) && !answerStarted)
  return (
    <div className="mb-2 w-full text-xs text-muted-foreground">
      <button type="button" aria-expanded={open} onClick={() => setChosen(!open)} className="inline-flex min-h-6 items-center gap-1.5 rounded transition-colors hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
        <ChevronRight className={`size-3.5 transition-transform motion-reduce:transition-none ${open ? 'rotate-90' : ''}`} aria-hidden />{label}
      </button>
      <Collapse open={open}>{children}</Collapse>
    </div>
  )
}

function FusionTrace({ panel, judge, streaming, answerStarted }: { panel: FusionPanelEntry[]; judge?: { platform: string; model: string } | null; streaming?: boolean; answerStarted: boolean }) {
  const { t } = useI18n()
  return (
    <Trace startOpen={!!streaming} live={streaming} answerStarted={answerStarted} label={`${t('playground.fusionTrace', { count: panel.length })}${streaming ? ' …' : ''}`}>
      <div className="mt-1 space-y-2 border-s ps-3">
        {panel.map((p, i) => (
          <div key={i}>
            <span className="font-mono font-medium">{routeLabel(p)}</span>
            {p.status === 'failed'
              ? <span className="ms-1.5 text-amber-700 dark:text-amber-400">{t('playground.fusionFailed')}{p.error ? `: ${p.error}` : ''}</span>
              : p.content ? <div className="whitespace-pre-wrap">{p.content}</div> : <span className="ms-1.5">…</span>}
          </div>
        ))}
        {judge && <div className="border-t pt-1.5"><span className="font-mono font-medium">{routeLabel(judge)}</span> <span>{t('playground.fusionJudgeSynth')}</span></div>}
      </div>
    </Trace>
  )
}

function ReplyTrace({ reasoning, search, answerStarted }: { reasoning?: string; search?: WebSearchMeta; answerStarted: boolean }) {
  const { t } = useI18n()
  const sources = search?.sources.length ?? 0
  return (
    <Trace startOpen={!!reasoning} answerStarted={answerStarted} label={<>
      {reasoning && (answerStarted ? 'Thinking' : 'Thinking…')}
      {sources > 0 && <span className="inline-flex items-center gap-1 text-sky-700 dark:text-sky-300"><Globe className="size-3.5" aria-hidden />{t('search.traceSources', { count: sources })}</span>}
    </>}>
      {search && sources > 0 && <SearchSources search={search} />}
      {reasoning && <div className="mt-1 whitespace-pre-wrap border-s ps-3 text-[13px] leading-relaxed">{reasoning}</div>}
    </Trace>
  )
}

function ReadAloud({ text }: { text: string }) {
  const [speaker, setSpeaker] = useState<Speaker | null>(null)
  useEffect(() => () => speaker?.stop(), [speaker])
  if (!canSpeak()) return null
  const label = speaker ? 'Stop reading' : 'Read aloud'
  return (
    <button type="button" aria-label={label} title={label} className={ACTION} onClick={() => {
      if (speaker) { speaker.stop(); return }
      const s = new Speaker(undefined, e => toast.error(`Could not read this aloud: ${e.message}`))
      setSpeaker(s)
      s.push(text)
      s.finish()
      void s.done.then(() => setSpeaker(cur => (cur === s ? null : cur)))
    }}>
      {speaker ? <Square className="size-3.5 fill-current" /> : <Volume2 className="size-3.5" />}
    </button>
  )
}
const ACTION = 'inline-flex size-7 items-center justify-center rounded-md border-0 bg-transparent text-muted-foreground transition-colors hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring'

/** Files and pictures of a message. Pictures of a video are named by their moment in it. */
export function MessageFiles({ msg }: { msg: ChatMessage }) {
  const [look, setLook] = useState<number | null>(null)
  const images = msg.images ?? []
  if (!images.length && !msg.files?.length) return null
  let at = 0
  const items: LightboxItem[] = []
  const groups = (msg.files ?? []).map(f => {
    const first = at
    for (let i = 0; i < (f.imageCount ?? 0) && at < images.length; i++, at++) items.push({ src: images[at], label: f.frameTimes?.[i] !== undefined ? `${f.filename} at ${clock(f.frameTimes[i])}` : f.filename })
    return { f, first, count: at - first }
  })
  const loose = at // pictures from older chats, which have no file record
  images.slice(at).forEach((src, i) => items.push({ src, label: `Picture ${i + 1}` }))
  const thumb = (i: number, size: string) => (
    <button key={i} type="button" aria-label={`Open ${items[i].label}`} onClick={() => setLook(i)} className="shrink-0 overflow-hidden rounded-lg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
      <ChatImage src={items[i].src} className={`${size} object-cover`} />
    </button>
  )
  return (
    <div className="flex max-w-full flex-wrap justify-end gap-2">
      {images.slice(loose).map((_, i) => thumb(loose + i, 'size-24'))}
      {groups.map(({ f, first, count }) => (f.kind === 'image' && count > 0 ? thumb(first, 'max-h-56 max-w-64') : (
        <div key={f.id} className="flex max-w-xs items-center gap-2.5 rounded-xl border bg-card p-2 pe-3 text-start">
          {count > 0 ? thumb(first, 'size-11') : <span className="grid size-11 shrink-0 place-items-center rounded-lg bg-muted text-muted-foreground"><FileIcon kind={f.kind} className="size-5" /></span>}
          <span className="min-w-0">
            <span className="block truncate text-[13px] font-medium" title={f.filename}>{f.filename}</span>
            <span className="block text-xs text-muted-foreground tabular-nums">{describeFile(f)}{f.truncated ? ' · shortened' : ''}</span>
          </span>
        </div>
      )))}
      {look !== null && <ImageLightbox items={items} start={look} onClose={() => setLook(null)} />}
    </div>
  )
}

function Reply({ msg }: { msg: ChatMessage }) {
  const { t } = useI18n()
  const meta = msg.meta
  const panel = meta?.fusionPanel
  if (msg.isError) {
    return msg.pauseInfo
      ? <PausedKeysBanner compact override={{ pausedCount: msg.pauseInfo.pausedKeyCount, soonestResumeAtMs: msg.pauseInfo.retryAtMs ?? null, allReturnSameMinute: msg.pauseInfo.allReturnSameMinute }} />
      : (
        <div role="alert" className="flex items-start gap-2 rounded-2xl border border-destructive/25 bg-destructive/10 px-4 py-2.5 text-sm text-destructive">
          <CircleAlert className="mt-0.5 size-4 shrink-0" aria-hidden />
          <div className="min-w-0"><p className="font-medium">{t('playground.errorTitle')}</p><p className="whitespace-pre-wrap break-words">{msg.content}</p></div>
        </div>
      )
  }
  const answerStarted = msg.content.length > 0
  return (
    <>
      {(msg.reasoning || !!meta?.webSearch?.sources.length) && <ReplyTrace reasoning={msg.reasoning} search={meta?.webSearch} answerStarted={answerStarted} />}
      {panel && panel.length > 0 && <FusionTrace panel={panel} judge={meta?.fusionJudge} streaming={meta?.fusionStreaming} answerStarted={answerStarted} />}
      <Markdown>{msg.content}</Markdown>
      {!msg.streaming && !!meta?.webSearch?.sources.length && (
        <ul className="mt-3 flex flex-wrap gap-2" aria-label="Sources">
          {meta.webSearch.sources.map((s, i) => (
            <li key={`${i}-${s.url}`}><a href={s.url} target="_blank" rel="noopener noreferrer" title={s.url} className="block w-44 rounded-xl border bg-card px-3 py-2 text-xs transition-colors hover:border-primary/40 hover:bg-muted/50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
              <span className="block truncate font-medium">{s.title || hostOf(s.url)}</span><span className="block truncate text-muted-foreground tabular-nums">[{i + 1}] {hostOf(s.url)}</span>
            </a></li>
          ))}
        </ul>
      )}
      {meta?.route && !msg.streaming && <RouteLine route={meta.route} />}
      {!msg.streaming && answerStarted && (
        <div className="-ms-1.5 mt-1.5 flex flex-wrap items-center gap-0.5 text-xs text-muted-foreground tabular-nums">
          <CopyButton text={msg.content} label={t('playground.copyReply')} className={ACTION} />
          <ReadAloud text={msg.content} />
          {(meta?.model || meta?.platform) && !meta.route && (
            <span className="ms-1 inline-flex min-w-0 items-center gap-1.5"><ModelMakerIcon modelId={meta.model} platform={meta.platform} className="size-3.5" /><span className="truncate font-mono">{meta.model}</span></span>
          )}
          {meta?.latency != null && <span className="ms-1.5">{(meta.latency / 1000).toFixed(1)} s</span>}
          {!!meta?.fallbackAttempts && <span className="ms-1.5">{meta.fallbackAttempts} {meta.fallbackAttempts > 1 ? t('playground.fallbacks') : t('playground.fallback')}</span>}
        </div>
      )}
    </>
  )
}

const FOLLOW_SLACK = 40

export function MessageList({ messages, phase, artifactHost, empty }: {
  messages: ChatMessage[]
  phase: 'idle' | 'searching' | 'answering'
  artifactHost: ArtifactHost
  empty: ReactNode
}) {
  const scroller = useRef<HTMLDivElement>(null)
  const follow = useRef(true)
  const lastTop = useRef(0)
  const [away, setAway] = useState(false)
  const count = messages.length
  const lastRole = messages[count - 1]?.role

  const down = (behavior: ScrollBehavior = 'auto') => scroller.current?.scrollTo?.({ top: scroller.current.scrollHeight, behavior })
  // Your own message, and another chat, always bring you to the end.
  useEffect(() => { if (lastRole === 'user' || count === 0) { follow.current = true; down() } }, [count, lastRole])
  useEffect(() => { if (follow.current) down() }, [messages, phase])
  // Pictures get their height after the text is there.
  const list = useRef<HTMLOListElement>(null)
  const has = count > 0
  useEffect(() => {
    if (!list.current) return
    const seen = new ResizeObserver(() => { if (follow.current) down() })
    seen.observe(list.current)
    return () => seen.disconnect()
  }, [has])

  return (
    <div className="relative flex min-h-0 flex-1 flex-col">
      <div ref={scroller} data-testid="transcript" className="min-h-0 flex-1 overflow-y-auto px-4 py-6 sm:px-6" onScroll={e => {
        // Follow the answer only while the reader is at the end; scrolling up lets go of it.
        const el = e.currentTarget
        const end = el.scrollHeight - el.scrollTop - el.clientHeight <= FOLLOW_SLACK
        if (end) follow.current = true
        else if (el.scrollTop < lastTop.current - 1) follow.current = false
        lastTop.current = el.scrollTop
        setAway(!end && !follow.current)
      }}>
        {count === 0 ? empty : (
          <ArtifactHostContext.Provider value={artifactHost}>
            <ol ref={list} className="mx-auto w-full max-w-[740px] space-y-6 text-[0.90625rem] leading-[1.65]" aria-label="Conversation">
              {messages.map((msg, i) => {
                const searched = msg.role === 'user' && (messages[i + 1]?.meta?.webSearch || (phase === 'searching' && i === count - 1))
                return msg.role === 'user' ? (
                  <li key={i} className="flex flex-col items-end gap-1.5">
                    <span className="sr-only">You</span>
                    <MessageFiles msg={msg} />
                    {msg.content && <div className="max-w-[85%] whitespace-pre-wrap break-words rounded-2xl rounded-ee-md bg-secondary px-4 py-2.5 text-secondary-foreground">{msg.content}</div>}
                    {searched && <span className="inline-flex items-center gap-1 text-xs text-sky-700 dark:text-sky-300"><Globe className="size-3.5" aria-hidden />Web search</span>}
                  </li>
                ) : (
                  <li key={i} className="min-w-0"><span className="sr-only">Tandemind</span><Reply msg={msg} /></li>
                )
              })}
              {phase !== 'idle' && lastRole === 'user' && (
                <li role="status" className="flex items-center gap-2 text-sm text-muted-foreground">
                  <span className="size-2 animate-pulse rounded-full bg-primary motion-reduce:animate-none" aria-hidden />
                  {phase === 'searching' ? 'Searching the web…' : 'Working on it…'}
                </li>
              )}
            </ol>
          </ArtifactHostContext.Provider>
        )}
      </div>
      {away && (
        <button type="button" aria-label="Go to the newest message" onClick={() => { follow.current = true; down('smooth') }}
          className="rise absolute bottom-3 left-1/2 grid size-9 -translate-x-1/2 place-items-center rounded-full border bg-popover text-foreground shadow-lg hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
          <ArrowDown className="size-4" />
        </button>
      )}
    </div>
  )
}
