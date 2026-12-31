import { useEffect, useRef, useState } from 'react'
import { Dialog as DialogPrimitive } from '@base-ui/react/dialog'
import { X } from 'lucide-react'
import { speechModel } from '@/hooks/use-dictation'
import { startRecording, transcribe, type Recording } from '@/lib/voice'
import { Speaker, canSpeak } from '@/lib/tts'

type State = 'idle' | 'listening' | 'transcribing' | 'thinking' | 'speaking'
const SAYS: Record<State | 'searching', [string, string]> = {
  idle: ['Paused', 'Press Space or the circle to talk'],
  listening: ['Listening', 'Stop talking for a moment and I will answer'],
  transcribing: ['Writing it down', ''],
  searching: ['Searching the web', 'Press Space to stop'],
  thinking: ['Thinking', 'Press Space to stop'],
  speaking: ['Speaking', 'Press Space to cut in'],
}
const GLOW: Record<State, string> = {
  idle: 'from-muted-foreground/40 to-muted-foreground/20',
  listening: 'from-emerald-400 to-teal-600',
  transcribing: 'from-teal-500 to-sky-600',
  thinking: 'from-sky-400 to-indigo-600',
  speaking: 'from-emerald-300 to-emerald-600',
}

/** Talk with the model hands-free: it listens, answers out loud, then listens again. */
export function VoiceModeOverlay({ apiKey, here, searching, engine, send, stop, onClose }: {
  apiKey?: string
  /** A Private chat: the voice is written out on this PC only. */
  here?: boolean
  /** The page is looking the question up on the web right now. */
  searching: boolean
  engine?: { state: { status: string } }
  send: (text: string, onText: (soFar: string) => void) => Promise<string | null>
  stop: () => void
  onClose: () => void
}) {
  const [state, setState] = useState<State>('idle')
  const [heard, setHeard] = useState('')
  const [answer, setAnswer] = useState('')
  const [error, setError] = useState('')
  const orb = useRef<HTMLButtonElement>(null)
  const mic = useRef<{ rec: Recording; end: (why: 'ended' | 'nothing') => void } | null>(null)
  const speaker = useRef<Speaker | null>(null)
  const work = useRef<AbortController | null>(null)
  const page = useRef({ send, stop, apiKey, here })
  useEffect(() => { page.current = { send, stop, apiKey, here } })

  /** One conversation: turn after turn until it is paused or closed. */
  const run = async () => {
    const job = work.current = new AbortController()
    const off = () => job.signal.aborted
    setError('')
    try {
      while (!off()) {
        let end!: (why: 'ended' | 'nothing') => void
        const ended = new Promise<'ended' | 'nothing'>(r => { end = r })
        const rec = await startRecording(why => end(why))
        if (off()) { rec.cancel(); return }
        mic.current = { rec, end }
        setState('listening')
        const why = await ended
        mic.current = null
        if (off() || why === 'nothing') { rec.cancel(); if (!off()) setState('idle'); return }
        setState('transcribing')
        const text = await transcribe(await rec.stop(), speechModel(page.current.here), page.current.apiKey, job.signal)
        if (off()) return
        if (!text) continue
        setHeard(text)
        setAnswer('')
        setState('thinking')
        const voice = canSpeak() ? new Speaker(() => { if (!off()) setState('speaking') }, e => setError(`The voice did not work: ${e.message}`)) : null
        speaker.current = voice
        let said = 0
        const reply = await page.current.send(text, soFar => { setAnswer(soFar); voice?.push(soFar.slice(said)); said = soFar.length })
        if (off()) return
        if (reply === null && !said) { voice?.stop(); setError('No answer came back. The chat behind this shows why.'); setState('idle'); return }
        voice?.finish()
        await voice?.done
        speaker.current = null
      }
    } catch (e) {
      if (!off()) { setError((e as Error).message); setState('idle') }
    }
  }
  const latestRun = useRef(run)
  useEffect(() => {
    // One tick later, so the first of React's two test mounts does not open the microphone.
    const timer = setTimeout(() => { void latestRun.current() }, 0)
    return () => { clearTimeout(timer); work.current?.abort(); mic.current?.rec.cancel(); mic.current = null; speaker.current?.stop() }
  }, [])

  // The circle breathes with your voice.
  useEffect(() => {
    if (state !== 'listening' || matchMedia('(prefers-reduced-motion: reduce)').matches) return
    let frame = 0
    const el = orb.current
    const draw = () => {
      if (el) el.style.transform = `scale(${1 + Math.min(0.35, (mic.current?.rec.level() ?? 0) * 3)})`
      frame = requestAnimationFrame(draw)
    }
    frame = requestAnimationFrame(draw)
    return () => { cancelAnimationFrame(frame); if (el) el.style.transform = '' }
  }, [state])

  /** Space or the circle: talk, finish talking, or cut the answer short. */
  const press = () => {
    if (state === 'listening') mic.current?.end('ended')
    else if (state === 'idle') void run()
    else if (state !== 'transcribing') {
      page.current.stop()
      work.current?.abort()
      speaker.current?.stop()
      void run()
    }
  }
  const [title, hint] = state === 'thinking' && engine?.state.status === 'loading' ? ['Waking up your model', 'About half a minute, only the first time'] : SAYS[state === 'thinking' && searching ? 'searching' : state]

  return (
    <DialogPrimitive.Root open onOpenChange={o => { if (!o) { if (state === 'thinking') stop(); onClose() } }}>
      <DialogPrimitive.Portal>
        <DialogPrimitive.Popup initialFocus={orb} aria-label="Voice mode" className="fixed inset-0 z-50 flex flex-col items-center bg-background text-foreground outline-none"
          onKeyDown={e => { if (e.key === ' ' && !(e.target as HTMLElement).closest('button')) { e.preventDefault(); press() } }}>
          <div className="flex w-full justify-end p-4">
            <DialogPrimitive.Close className="inline-flex h-10 items-center gap-2 rounded-full border px-4 text-sm hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"><X className="size-4" aria-hidden />End<kbd className="font-sans text-xs text-muted-foreground">Esc</kbd></DialogPrimitive.Close>
          </div>
          <div className="flex min-h-0 flex-1 flex-col items-center justify-center gap-10 px-6">
            <button ref={orb} type="button" onClick={press} aria-label={state === 'listening' ? 'Finish talking' : state === 'idle' ? 'Start talking' : 'Cut in and talk'}
              className={`size-44 rounded-full bg-linear-to-br shadow-[0_0_90px_-10px] shadow-primary/50 focus-visible:outline-3 focus-visible:outline-offset-8 focus-visible:outline-ring sm:size-52 ${GLOW[state]} ${state === 'thinking' || state === 'transcribing' || state === 'speaking' ? 'animate-pulse motion-reduce:animate-none' : ''}`} />
            <div role="status" className="text-center"><p className="text-2xl font-semibold tracking-tight">{title}</p><p className="mt-1 min-h-5 text-sm text-muted-foreground">{hint}</p>
              {error && <p role="alert" className="mt-2 max-w-md text-sm text-destructive">{error}</p>}</div>
          </div>
          <div className="max-h-[32vh] w-full max-w-2xl space-y-2 overflow-y-auto px-6 pb-10 text-center" aria-live="off">
            {heard && <p className="text-sm text-muted-foreground">{heard}</p>}
            {answer && <p className="whitespace-pre-wrap text-lg leading-relaxed text-pretty">{answer}</p>}
          </div>
        </DialogPrimitive.Popup>
      </DialogPrimitive.Portal>
    </DialogPrimitive.Root>
  )
}
