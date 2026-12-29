import { useEffect, useRef, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { AudioLines } from 'lucide-react'
import { useNavigate } from 'react-router-dom'
import { DropOverlay } from '@/components/attachments/drop-overlay'
import { ChatWelcome } from '@/components/chat/chat-welcome'
import { InspectorDrawer } from '@/components/chat/inspector-drawer'
import { useInspector } from '@/hooks/use-inspector'
import { MessageFiles, MessageList } from '@/components/chat/message-list'
import { MultimodalComposer } from '@/components/chat/multimodal-composer'
import { ChatSettings } from '@/components/chat/settings-panel'
import { ArtifactPanel } from '@/components/playground/artifact-panel'
import { LocalModelSettings } from '@/components/playground/local-model-settings'
import { TopWorkspaceBar } from '@/components/shell/top-workspace-bar'
import { VoiceModeOverlay } from '@/components/voice/voice-mode-overlay'
import { SpeechSetupDialog, VoiceSettings } from '@/components/voice/voice-settings'
import { useArtifact } from '@/hooks/use-artifact'
import { useChat } from '@/hooks/use-chat'
import { useChatModels } from '@/hooks/use-chat-models'
import { useDictation, useVoiceStatus, type SpeechUse } from '@/hooks/use-dictation'
import { useSearchReadiness } from '@/hooks/use-search-readiness'
import { useI18n } from '@/i18n'
import { apiFetch } from '@/lib/api'
import { extractArtifacts } from '@/lib/artifacts'
import { useChatCommands } from '@/lib/chat-commands'
import { MAX_ATTACHMENTS, estimateTokens, imageRefs, ingest, toMessageFile, type Staged } from '@/lib/chat-files'
import { readSampling, writeSampling, type SamplingSettings } from '@/lib/playground-sampling'
import { searchReadinessHint } from '@/lib/search'
import { appendDictation } from '@/lib/transcription'
import { READ_SEARCH_KEY, Speaker, canSpeak } from '@/lib/tts'
import { toast } from '@/lib/toast'
import { canTranscribe } from '@/lib/voice'

const PROMPT_KEY = 'playground.systemPrompt'
const SEARCH_KEY = 'playground.webSearch'

/** Files for the next message. Each is read by the server as soon as it is added. */
function useStagedFiles(target: 'local' | 'cloud') {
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
        const item: Staged = { id: crypto.randomUUID(), name: file.name, size: file.size, abort: new AbortController(), ...(file.type.startsWith('image/') ? { preview: URL.createObjectURL(file) } : {}) }
        set([...now.current, item])
        ingest(file, target, item.abort.signal).then(done => {
          done.warnings?.forEach(w => toast.info(w))
          set(now.current.map(f => (f.id === item.id ? { ...f, file: done } : f)))
        }).catch(err => { if (!item.abort.signal.aborted) { toast.error((err as Error).message); remove(item.id) } })
      }
    },
  }
}

export default function ChatPage() {
  const { t } = useI18n()
  const navigate = useNavigate()
  const models = useChatModels()
  const [systemPrompt, setPrompt] = useState(() => localStorage.getItem(PROMPT_KEY) ?? '')
  const setSystemPrompt = (v: string) => { setPrompt(v); localStorage.setItem(PROMPT_KEY, v) }
  const [sampling, setSamplingState] = useState<SamplingSettings>(readSampling)
  const setSampling = (v: SamplingSettings) => { setSamplingState(v); writeSampling(v) }
  const [webOn, setWebOn] = useState(() => localStorage.getItem(SEARCH_KEY) === '1')
  const search = useSearchReadiness()
  const searchHint = search.available ? undefined : searchReadinessHint(search.data, search.failed, search.loading, t)

  const chat = useChat({ models, systemPrompt, setSystemPrompt, sampling })
  const { messages, phase } = chat
  const staged = useStagedFiles(models.target)
  const { data: types } = useQuery<{ accept?: string }>({ queryKey: ['attachment-types'], queryFn: () => apiFetch('/api/attachments/types'), staleTime: Infinity })
  const artifact = useArtifact(messages, phase !== 'idle')
  const inspector = useInspector('playground.settingsOpen')

  const [input, setInput] = useState('')
  const [setup, setSetup] = useState(false)
  const [voiceMode, setVoiceMode] = useState(false)
  const inputRef = useRef<HTMLTextAreaElement>(null)
  const fileRef = useRef<HTMLInputElement>(null)
  const reader = useRef<Speaker | null>(null)
  useEffect(() => { inputRef.current?.focus(); return () => reader.current?.stop() }, [])

  const onSpeech = (text: string, use: SpeechUse) => {
    if (use === 'dictate') { setInput(prev => appendDictation(prev, text)); setTimeout(() => inputRef.current?.focus()); return }
    if (!search.available) toast.info(searchHint ?? t('search.playgroundNoKeys'))
    const speaker = reader.current = localStorage.getItem(READ_SEARCH_KEY) === '1' && canSpeak() ? new Speaker(undefined, e => toast.error(e.message)) : null
    let said = 0
    void chat.send(text, { search: search.available, onText: soFar => { speaker?.push(soFar.slice(said)); said = soFar.length } }).then(() => speaker?.finish())
  }
  const voice = useDictation({ apiKey: chat.apiKey, onText: onSpeech, onSetup: () => setSetup(true) })
  const voiceStatus = useVoiceStatus().data

  const send = () => {
    const files = staged.files.flatMap(f => f.file ?? [])
    void chat.send(input, { files, search: webOn && search.available })
    setInput('')
    staged.clear()
  }
  const fresh = () => { reader.current?.stop(); voice.cancel(); staged.clear(); setInput(''); if (artifact.artifact) artifact.close(); inputRef.current?.focus() }

  useChatCommands(c => {
    if (c.do === 'new') { chat.startNew(); fresh() }
    else if (c.do === 'open') { chat.open(c.id); fresh() }
    else if (c.do === 'renamed') chat.renamed(c.id, c.title)
    else if (c.do === 'deleted') chat.deleted(c.id)
    else if (c.do === 'inspector') inspector.toggle()
    else if (!voiceMode) void voice.toggle(c.do === 'dictate' ? 'dictate' : 'search')
  })

  const choose = (accept?: string) => {
    const el = fileRef.current
    if (!el) return
    const all = el.accept
    if (accept) el.accept = accept
    el.click()
    el.accept = all
  }
  const pictures = staged.files.some(f => f.preview || (f.file && imageRefs(f.file).length > 0))
  const used = staged.files.length === 0 ? 0
    : estimateTokens([{ content: systemPrompt }, ...messages, { content: input, files: staged.files.flatMap(f => (f.file ? toMessageFile(f.file) : [])), images: staged.files.flatMap(f => (f.file ? imageRefs(f.file) : [])) }])
  const made = messages.flatMap((m, i) => (m.role === 'assistant' && !m.streaming ? extractArtifacts(m.content, i) : [])).reverse()
  const media = messages.filter(m => m.images?.length || m.files?.length).reverse()

  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
      <TopWorkspaceBar models={models} inspector={inspector.open} onInspector={inspector.toggle}>
        <button type="button" title="Talk with the model hands-free" onClick={() => { voice.cancel(); reader.current?.stop(); if (canTranscribe(voiceStatus)) setVoiceMode(true); else setSetup(true) }}
          className="inline-flex h-9 shrink-0 items-center gap-1.5 rounded-lg px-2.5 text-[13px] font-medium text-muted-foreground transition-colors hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring pointer-coarse:h-11">
          <AudioLines className="size-4.5" aria-hidden /><span className="max-sm:sr-only">Voice mode</span>
        </button>
      </TopWorkspaceBar>
      <div className="relative flex min-h-0 flex-1 overflow-hidden">
        <div className="flex min-w-0 flex-1 flex-col">
          <MessageList messages={messages} phase={phase} artifactHost={artifact.host} empty={
            <ChatWelcome models={models} onLook={() => choose('image/*,video/*')} onVoiceSearch={() => void voice.toggle('search')} onAgent={() => navigate('/agent')}
              onSummarize={() => { setInput(prev => prev || 'Summarize this document. Start with the main point, then the details that matter.'); choose('.pdf,.docx,.pptx,.xlsx,.txt,.md,.csv') }} />
          } />
          <MultimodalComposer inputRef={inputRef} fileRef={fileRef} value={input} onChange={setInput} files={staged.files} onFiles={staged.add} onRemoveFile={staged.remove}
            accept={types?.accept ?? ''} used={used} context={models.context} busy={phase !== 'idle'} onSend={send} onStop={chat.stop} voice={voice}
            warning={pictures && models.blind ? t('playground.visionWarning', { model: models.label }) : undefined}
            webSearch={{ on: webOn && search.available, unavailable: searchHint, toggle: () => {
              if (!search.available) { toast.info(searchHint ?? t('search.playgroundNoKeys')); return }
              localStorage.setItem(SEARCH_KEY, webOn ? '0' : '1')
              setWebOn(!webOn)
            } }} />
        </div>
        {inspector.open && !artifact.artifact && <InspectorDrawer onClose={inspector.close} tabs={[
          { id: 'settings', label: 'Settings', content: (
            <div className="space-y-6">
              <LocalModelSettings model={models.selected} purpose="chat" />
              <ChatSettings systemPrompt={systemPrompt} onSystemPromptChange={setSystemPrompt} sampling={sampling} onSamplingChange={setSampling} reasoning={models.reasoning} onReasoningChange={models.setReasoning}><VoiceSettings /></ChatSettings>
            </div>
          ) },
          { id: 'media', label: 'Files', content: media.length === 0 ? <Nothing>Photos, videos and documents you add to this chat show up here.</Nothing> : <ul className="space-y-3">{media.map((m, i) => <li key={i} className="[&>div]:justify-start"><MessageFiles msg={m} /></li>)}</ul> },
          { id: 'artifacts', label: 'Made here', content: made.length === 0 ? <Nothing>Web pages and drawings the model makes in this chat show up here.</Nothing> : (
            <ul className="space-y-2">{made.map(a => <li key={a.id}><button type="button" onClick={() => artifact.show(a)} className="w-full rounded-xl border p-3 text-start hover:bg-muted/60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"><span className="block truncate text-[13px] font-medium">{a.title ?? a.filename}</span><span className="block text-xs text-muted-foreground">{a.kind === 'svg' ? 'Drawing' : 'Web page'}</span></button></li>)}</ul>
          ) },
        ]} />}
        {artifact.artifact && <ArtifactPanel artifact={artifact.artifact} open={artifact.open} width={artifact.width} onWidthChange={artifact.setWidth} onWidthCommit={artifact.commitWidth} onClose={artifact.close} />}
      </div>
      <DropOverlay onFiles={staged.add} />
      {setup && <SpeechSetupDialog onClose={() => setSetup(false)} />}
      {voiceMode && <VoiceModeOverlay apiKey={chat.apiKey} searching={phase === 'searching'} engine={models.engine} stop={chat.stop} onClose={() => setVoiceMode(false)}
        send={(text, onText) => chat.send(text, { search: webOn && search.available, spoken: true, onText })} />}
    </div>
  )
}

function Nothing({ children }: { children: string }) {
  return <p className="rounded-xl border border-dashed p-4 text-center text-[13px] text-muted-foreground">{children}</p>
}
