import { useEffect, useRef, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { apiFetch } from '@/lib/api'
import { DICTATION_MODEL_STORAGE_KEY } from '@/lib/transcription'
import { toast } from '@/lib/toast'
import { autoSend, canTranscribe, SEND_AFTER_MS, startRecording, transcribe, type Recording, type VoiceStatus } from '@/lib/voice'

export type SpeechUse = 'dictate' | 'search'

export function useVoiceStatus() {
  return useQuery<VoiceStatus>({
    queryKey: ['voice-status'], queryFn: () => apiFetch('/api/voice/status'),
    refetchInterval: q => (q.state.data?.localWhisper?.downloading ? 1000 : false),
  })
}

/** here: a Private chat, so the voice is written out on this PC or not at all. */
export const speechModel = (here = false) => { if (here) return 'local-whisper'; try { return localStorage.getItem(DICTATION_MODEL_STORAGE_KEY) || 'auto' } catch { return 'auto' } }

/** The two microphone buttons of the composer: speak to type, or speak to search. */
export function useDictation({ apiKey, here = false, onText, onSend, onSetup }: { apiKey?: string; here?: boolean; onText: (text: string, use: SpeechUse) => void; /** Sends what is in the box, the words just said included. */ onSend: () => void; onSetup: () => void }) {
  const status = useVoiceStatus()
  const [phase, setPhase] = useState<'idle' | 'recording' | 'transcribing'>('idle')
  const [kind, setKind] = useState<SpeechUse>('dictate')
  const [recording, setRecording] = useState<Recording | null>(null)
  const live = useRef<Recording | null>(null)
  const job = useRef<AbortController | null>(null)
  const starting = useRef(false)
  const gone = useRef(false)
  useEffect(() => { gone.current = false; return () => { gone.current = true; live.current?.cancel(); job.current?.abort() } }, [])
  const latest = useRef(onText)
  useEffect(() => { latest.current = onText })
  // The words reach the box first; one render later the page can send them.
  const [asked, setAsked] = useState(0)
  const sent = useRef(0)
  useEffect(() => { if (asked !== sent.current) { sent.current = asked; onSend() } }, [asked, onSend])

  const cancel = () => { live.current?.cancel(); live.current = null; job.current?.abort(); setRecording(null); setPhase('idle') }

  const finish = async (use: SpeechUse, send: boolean) => {
    const rec = live.current
    if (!rec) return
    live.current = null
    setRecording(null)
    setPhase('transcribing')
    const controller = job.current = new AbortController()
    try {
      const text = await transcribe(await rec.stop(), speechModel(here), apiKey, controller.signal)
      if (controller.signal.aborted) return
      if (text) { latest.current(text, use); if (send && use === 'dictate') setAsked(n => n + 1) }
      else toast.info('I did not hear any words. Try again a little closer to the microphone.')
    } catch (err) {
      if (!controller.signal.aborted) toast.error(`Could not write down what you said: ${(err as Error).message}`)
    } finally { if (!controller.signal.aborted) setPhase('idle') }
  }

  const toggle = async (use: SpeechUse) => {
    if (live.current) { void finish(kind, false); return }
    if (phase !== 'idle' || starting.current) return
    starting.current = true
    try {
      const s = status.data ?? (await status.refetch()).data
      if (!canTranscribe(s, here)) { onSetup(); return }
      // A pause ends it and sends it. A quiet voice may not be noticed: dictation then goes on until you press Send.
      const rec = await startRecording(use === 'search' ? why => { if (why === 'nothing') { cancel(); toast.info('I did not hear anything.') } else void finish(use, true) } : autoSend() ? why => { if (why === 'ended') void finish(use, true) } : undefined, use === 'search' ? undefined : SEND_AFTER_MS)
      if (gone.current) { rec.cancel(); return }
      live.current = rec
      setKind(use)
      setRecording(rec)
      setPhase('recording')
    } catch (err) { toast.error(`The microphone could not be used: ${(err as Error).message}`) } finally { starting.current = false }
  }
  return { phase, kind, stream: recording?.stream ?? null, toggle, cancel, /** Stop listening, write it down and send it. */ finish: () => finish(kind, true) }
}
