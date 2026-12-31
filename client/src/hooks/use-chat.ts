import { useEffect, useRef, useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { readRoute } from '@/components/route-line'
import type { ChatModels } from '@/hooks/use-chat-models'
import { useI18n } from '@/i18n'
import { apiFetch } from '@/lib/api'
import { imageRefs, requestText, toMessageContent, toMessageFile, type Ingested } from '@/lib/chat-files'
import { rememberStoredImages, resolveImagesForRequest } from '@/lib/playground-attachments'
import {
  autoTitle, createConversation, fusionReply, getConversation, readActiveConversationId, requestHistory, toStoredMessages,
  updateConversation, writeActiveConversationId, type ChatMessage, type FusionPanelEntry, type WebSearchMeta,
} from '@/lib/playground-conversations'
import { reasoningRequestParams } from '@/lib/playground-reasoning'
import { samplingRequestParams, type SamplingSettings } from '@/lib/playground-sampling'
import { readChatStream } from '@/lib/playground-stream'
import { toast } from '@/lib/toast'
import { searchWeb } from '@/lib/voice-search'

interface SendOptions {
  files?: Ingested[]
  /** Look the question up on the web first. */
  search?: boolean
  /** The answer is read aloud, so it should be short and plain. */
  spoken?: boolean
  /** The answer so far, each time it grows. */
  onText?: (text: string) => void
}

const SPOKEN = 'This answer is read aloud to someone who is talking with you. Answer in one to four short, natural sentences. No lists, tables, code or links unless they ask for them.'

/** An answer being written. It goes on when another chat or page is opened, so a chat with the cloud can run next to one with this PC. */
interface Live { controller: AbortController; id: number | null; messages: ChatMessage[]; phase: 'searching' | 'answering'; view: ((l: Live) => void) | null }
const running = new Set<Live>()

/** One conversation: its messages, sending, stopping, and saving it on the server. */
export function useChat({ models, systemPrompt, setSystemPrompt, sampling }: {
  models: ChatModels
  systemPrompt: string
  setSystemPrompt: (v: string) => void
  sampling: SamplingSettings
}) {
  const { t } = useI18n()
  const queryClient = useQueryClient()
  const { data: keyData } = useQuery<{ apiKey: string }>({ queryKey: ['unified-key'], queryFn: () => apiFetch('/api/settings/api-key') })
  const [messages, setMessages] = useState<ChatMessage[]>([])
  /** What is happening for the last question: looking it up, or writing the answer. */
  const [phase, setPhase] = useState<'idle' | 'searching' | 'answering'>('idle')
  const [conversationId, setConversationId] = useState<number | null>(null)

  // Read by saves that finish after the page has moved on.
  const idRef = useRef<number | null>(null)
  const titleRef = useRef('')
  // One create per chat, so two quick saves cannot make two rows.
  const createRef = useRef<Promise<number | null> | null>(null)
  /** The answer being written in the chat on screen. */
  const liveRef = useRef<Live | null>(null)
  const openRef = useRef(0)
  const messagesRef = useRef<ChatMessage[]>([])
  const show = (msgs: ChatMessage[]) => { messagesRef.current = msgs; setMessages(msgs) }

  const watch = (l: Live) => { liveRef.current = l; l.view = x => { show(x.messages); setPhase(x.phase) }; l.view(l) }
  /** Leaves the answer to itself: it is saved to its own chat when it is done. */
  const leave = () => { if (liveRef.current) liveRef.current.view = null; liveRef.current = null; openRef.current++; setPhase('idle') }
  useEffect(() => () => { if (liveRef.current) liveRef.current.view = null }, [])

  const refresh = () => { void queryClient.invalidateQueries({ queryKey: ['playground-conversations'] }) }
  const adopt = (id: number, title: string) => {
    idRef.current = id
    titleRef.current = title
    setConversationId(id)
    writeActiveConversationId(id)
  }
  // The answer stays on screen, but a failed save must not be silent.
  const saveFailed = (err: unknown) => { console.error('[chat] could not save the conversation', err); toast.error(t('playground.saveFailed')) }
  // How the chat is set now, not how it was when its last question was sent.
  const setup = useRef<{ model: string; systemPrompt: string | null; hubMode: string | null }>({ model: 'auto', systemPrompt: null, hubMode: null })
  useEffect(() => { setup.current = { model: models.selected, systemPrompt: systemPrompt.trim() || null, hubMode: models.route } })
  const patch = (msgs: ChatMessage[]) => ({ messages: toStoredMessages(msgs), ...setup.current })

  /** The row to save into, made with the first message. Null when that failed. */
  const rowFor = (msgs: ChatMessage[]): Promise<number | null> => {
    if (idRef.current !== null) return Promise.resolve(idRef.current)
    if (!createRef.current) {
      const pending: Promise<number | null> = createConversation({ title: autoTitle(msgs), ...patch(msgs) })
        .then(created => {
          rememberStoredImages(msgs, created.messages ?? [])
          // Only while this chat is still open: a late answer must not pull the person back to it.
          if (createRef.current === pending) adopt(created.id, created.title)
          refresh()
          return created.id
        })
        .catch(err => {
          if (createRef.current === pending) createRef.current = null
          saveFailed(err)
          return null
        })
      createRef.current = pending
    }
    return createRef.current
  }

  /** Saves the chat. `target` is the row a send was bound to when it started; `open`: that chat is the one on screen, so its settings and name are known too. */
  const persist = async (msgs: ChatMessage[], target?: Promise<number | null>, open = true) => {
    const title = titleRef.current
    const now = patch(msgs)
    const id = await (target ?? rowFor(msgs))
    if (id === null) return
    try {
      const name = idRef.current === id ? titleRef.current : title
      const saved = await updateConversation(id, open ? { title: name || autoTitle(msgs), ...now } : { messages: now.messages })
      rememberStoredImages(msgs, saved.messages ?? [])
      if (idRef.current === id) titleRef.current = saved.title
      refresh()
    } catch (err) { saveFailed(err) }
  }

  const finished = (msgs: ChatMessage[]) => msgs.map(m => (m.streaming ? { ...m, streaming: undefined } : m))
  /** Leaving a chat while it is being answered saves the part that had arrived, in case the app is closed before the rest is there. */
  const bank = () => { if (liveRef.current && messagesRef.current.length > 0) void persist(finished(messagesRef.current)) }

  const reset = () => {
    leave()
    idRef.current = null
    titleRef.current = ''
    createRef.current = null
    setConversationId(null)
    writeActiveConversationId(null)
    models.setRoute(null)
    show([])
  }
  const load = async (id: number) => {
    leave()
    const turn = openRef.current
    const still = [...running].find(l => l.id === id)
    const c = await getConversation(id)
    if (turn !== openRef.current) return // something else was opened meanwhile
    createRef.current = null
    show(still ? finished(still.messages) : c.messages ?? [])
    models.pick(c.model ?? 'auto')
    models.setRoute(c.hubMode ?? null)
    setSystemPrompt(c.systemPrompt ?? '')
    adopt(c.id, c.title)
    if (still && running.has(still)) watch(still)
  }

  // Reopen what was on screen before a reload; a chat deleted elsewhere becomes a new one.
  useEffect(() => {
    const stored = readActiveConversationId()
    // eslint-disable-next-line react-hooks/set-state-in-effect
    if (stored !== null) load(stored).catch(() => writeActiveConversationId(null))
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  /** Sends one message and hands back the finished answer, or null when there is none. */
  const send = async (text: string, { files = [], search = false, spoken = false, onText }: SendOptions = {}): Promise<string | null> => {
    text = text.trim()
    if ((!text && files.length === 0) || liveRef.current) return null
    const images = files.flatMap(imageRefs)
    const keep = /^(?:please\s+)?remember(?:\s+that|:)\s+(.{4,600})$/is.exec(text)?.[1]
    if (keep) apiFetch('/api/memory', { method: 'POST', body: JSON.stringify({ text: keep }) }).then(() => toast.success('Saved. See Agent, Memory to change it.'), err => toast.info((err as Error).message))
    const asked: ChatMessage[] = [...messagesRef.current, {
      role: 'user', content: text,
      ...(images.length ? { images } : {}),
      ...(files.length ? { files: files.map(toMessageFile) } : {}),
    }]
    // The row is made now, next to the answer, and every save below goes to it even if another chat is opened.
    const target = rowFor(asked)
    const controller = new AbortController()
    const live: Live = { controller, id: idRef.current, messages: asked, phase: 'answering', view: null }
    running.add(live)
    void target.then(id => { live.id = id })
    watch(live)
    const onScreen = () => liveRef.current === live
    const draw = (msgs: ChatMessage[], phase = live.phase) => { live.messages = msgs; live.phase = phase; live.view?.(live) }
    const end = async (msgs: ChatMessage[]) => { draw(msgs); await persist(msgs, target, onScreen()) }
    const fail = (content: string, extra: Partial<ChatMessage> = {}) => end([...asked, { role: 'assistant', isError: true, content, ...extra }])

    try {
      const headers: Record<string, string> = { 'Content-Type': 'application/json' }
      if (keyData?.apiKey) headers.Authorization = `Bearer ${keyData.apiKey}`

      let web: { context: string; meta: WebSearchMeta } | null = null
      if (search && text) {
        draw(asked, 'searching')
        try { web = await searchWeb(text, headers, controller.signal) } catch (err) {
          if (controller.signal.aborted) throw err
          toast.error(t('search.playgroundFailed', { reason: err instanceof Error ? err.message : String(err) }))
        }
        draw(asked, 'answering')
      }

      // A model picked by name is the answer to "who answers": routing only applies to Auto.
      // Nothing picked for this chat, or Private for the whole app: the server knows how the app is set.
      if (models.selected !== 'auto') headers['x-hub-mode'] = 'off'
      else if (models.route !== null && !models.locked) headers['x-hub-mode'] = models.route || 'smart'
      const history = await Promise.all(requestHistory(asked).map(async m => ({
        role: m.role, content: toMessageContent(requestText(m), await resolveImagesForRequest(m.images)),
      })))
      if (controller.signal.aborted) return null
      const system = systemPrompt.trim()
      // What Tandemind remembers about this. Never worth failing a message over.
      const memory = text ? await apiFetch<{ text: string }>('/api/memory/context', { method: 'POST', signal: controller.signal, body: JSON.stringify({ query: text.slice(0, 20_000), local: models.localOnly || models.selected.startsWith('local/') }) }).then(m => m.text, () => '') : ''
      if (controller.signal.aborted) return null
      const start = Date.now()
      const res = await fetch(`${import.meta.env.BASE_URL.replace(/\/$/, '')}/v1/chat/completions`, {
        method: 'POST', headers, signal: controller.signal,
        body: JSON.stringify({
          messages: [
            ...(system ? [{ role: 'system', content: system }] : []),
            ...(memory ? [{ role: 'system', content: memory }] : []),
            ...(web ? [{ role: 'system', content: web.context }] : []),
            ...(spoken ? [{ role: 'system', content: SPOKEN }] : []),
            ...history,
          ],
          ...samplingRequestParams(sampling),
          ...reasoningRequestParams(models.reasoningChoice),
          ...(models.selected !== 'auto' ? { model: models.selected } : {}),
          stream: true,
        }),
      })

      if (!res.ok) {
        const err = await res.json().catch(() => ({})) as { error?: { message?: string; code?: string; pausedKeyCount?: number; retryAtMs?: number; allReturnSameMinute?: boolean } }
        const e = err.error
        const paused = res.status === 429 && (e?.code === 'rate_limit_exceeded' || typeof e?.pausedKeyCount === 'number' || typeof e?.retryAtMs === 'number')
        await fail(e?.message ?? `HTTP ${res.status}`, paused ? { pauseInfo: { pausedKeyCount: e?.pausedKeyCount, retryAtMs: e?.retryAtMs ?? null, allReturnSameMinute: e?.allReturnSameMinute } } : {})
        return null
      }

      const [platform, ...rest] = (res.headers.get('X-Routed-Via') ?? '').split('/')
      const attempts = res.headers.get('X-Fallback-Attempts')
      const meta: NonNullable<ChatMessage['meta']> = {
        ...(platform ? { platform, model: rest.join('/') } : {}),
        ...(attempts ? { fallbackAttempts: parseInt(attempts) } : {}),
        route: readRoute(res.headers),
        ...(web ? { webSearch: web.meta } : {}),
      }

      if (res.body && models.selected === 'fusion') return await readFusion(res.body, asked, start, end, draw, onText)

      if (!res.body || !(res.headers.get('Content-Type') ?? '').includes('text/event-stream')) {
        const data = await res.json()
        const content: string = data.choices?.[0]?.message?.content ?? JSON.stringify(data, null, 2)
        onText?.(content)
        await end([...asked, { role: 'assistant', content, meta: { ...meta, ...(data._routed_via ?? {}), latency: Date.now() - start } }])
        return content
      }

      let content = ''
      let reasoning = ''
      let failure: string | null = null
      const grow = (streaming: boolean): ChatMessage[] => {
        const next = [...asked]
        // An answer that broke halfway keeps what it managed to say.
        if (content || reasoning || failure === null) next.push({ role: 'assistant', content, ...(reasoning ? { reasoning } : {}), ...(streaming ? { streaming: true } : {}), meta: { ...meta, latency: Date.now() - start } })
        if (failure !== null) next.push({ role: 'assistant', isError: true, content: failure })
        draw(next)
        return next
      }
      await readChatStream(res.body, {
        onDelta: d => { content += d; grow(true); onText?.(content) },
        onReasoning: d => { reasoning += d; grow(true) },
        onError: m => { failure = m; grow(true) },
      })
      await end(grow(false))
      return failure === null ? content : null
    } catch (err) {
      if (controller.signal.aborted) return null // stopped or left on purpose
      await fail(err instanceof Error ? err.message : String(err))
      return null
    } finally {
      running.delete(live)
      if (live.view) live.view = null
      if (onScreen()) { liveRef.current = null; setPhase('idle') }
    }
  }

  // The multi-model answer: panel answers and the judge arrive first, then the final text.
  const readFusion = async (stream: ReadableStream<Uint8Array>, asked: ChatMessage[], start: number, end: (m: ChatMessage[]) => Promise<void>, draw: (m: ChatMessage[]) => void, onText?: (t: string) => void) => {
    const reader = stream.getReader()
    const dec = new TextDecoder()
    let buf = ''
    let content = ''
    let failure: string | null = null
    let judge: { platform: string; model: string } | null = null
    const panel: FusionPanelEntry[] = []
    const grow = (streaming: boolean) => {
      const next = [...asked, ...fusionReply(content, { latency: Date.now() - start, fusionPanel: [...panel], fusionJudge: judge, fusionStreaming: streaming }, failure)]
      draw(next)
      return next
    }
    grow(true)
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      buf += dec.decode(value, { stream: true })
      const lines = buf.split('\n')
      buf = lines.pop() ?? ''
      for (const line of lines) {
        const d = line.trim().startsWith('data:') ? line.trim().slice(5).trim() : ''
        if (!d || d === '[DONE]') continue
        let obj: { _fusion?: FusionPanelEntry & { event: string }; error?: { message?: string }; choices?: { delta?: { content?: string } }[] }
        try { obj = JSON.parse(d) } catch { continue }
        if (obj._fusion?.event === 'panel') { const entry: FusionPanelEntry & { event?: string } = { ...obj._fusion }; delete entry.event; panel.push(entry) }
        else if (obj._fusion?.event === 'judge') judge = { platform: obj._fusion.platform, model: obj._fusion.model }
        else if (obj.error) failure = String(obj.error.message ?? t('common.unknownError'))
        else if (obj.choices?.[0]?.delta?.content) { content += obj.choices[0].delta.content; onText?.(content) }
        grow(true)
      }
    }
    await end(grow(false))
    return failure === null ? content : null
  }

  return {
    messages, phase, conversationId, send, apiKey: keyData?.apiKey, refresh,
    /** Stops the answer and keeps what is there. */
    stop: () => {
      const l = liveRef.current
      if (!l) return
      leave()
      l.controller.abort()
      const kept = finished(messagesRef.current)
      show(kept)
      void persist(kept)
    },
    startNew: () => { bank(); reset() },
    open: (id: number) => {
      if (id === idRef.current) return
      bank()
      load(id).catch(err => { console.error('[chat] could not open the conversation', err); toast.error(t('playgroundSessions.loadFailed')); refresh() })
    },
    renamed: (id: number, title: string) => { if (idRef.current === id) titleRef.current = title },
    /** Another route for this chat, kept at once and not only with the next question. */
    setRoute: (route: string) => {
      models.setMode(route)
      if (idRef.current !== null && !(models.locked && route !== 'private')) updateConversation(idRef.current, { hubMode: route, model: 'auto' }).catch(saveFailed)
    },
    deleted: (id: number) => { for (const l of running) if (l.id === id) l.controller.abort(); if (idRef.current === id) reset() },
  }
}
