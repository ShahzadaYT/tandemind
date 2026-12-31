// The microphone for dictation, voice search and voice mode: record, notice when the person
// stops talking, turn the clip into text through the gateway's own /v1/audio/transcriptions
// (speech recognition on this PC first, see server/src/services/local-whisper.ts).

import { pickRecordingMimeType, recordingFilename } from './transcription'

export interface VoiceStatus {
  localWhisper: { installed: boolean; kind?: 'fast' | 'all' | null; supported: boolean; downloading: { bytes: number; total: number } | null; error?: string | null; downloadBytes: { fast: number; all: number } }
  cloudSttAvailable: boolean
  ttsAvailable: boolean
  localOnly: boolean
}

export const canTranscribe = (s: VoiceStatus | undefined, here = false) => !!s && (s.localWhisper.installed || (s.cloudSttAvailable && !s.localOnly && !here))

export const SILENCE_MS = 1500
/** Dictation waits longer: a breath in the middle of a sentence must not send it. */
export const SEND_AFTER_MS = 2500
/** '0': words you dictate wait in the box until you send them yourself. */
export const AUTO_SEND_KEY = 'voice.autoSend'
export const autoSend = () => { try { return localStorage.getItem(AUTO_SEND_KEY) !== '0' } catch { return true } }
/** Nothing said at all for this long: stop listening. */
export const NOTHING_MS = 10_000
const TICK_MS = 50

/**
 * Tells when speech has ended. Feed it the loudness (RMS, 0 to 1) of each tick. The
 * room's own noise is learned as it goes, so a loud fan is not taken for a voice.
 */
export function createEndDetector(tickMs = TICK_MS, silenceMs = SILENCE_MS, nothingMs = NOTHING_MS) {
  let floor = 0.01
  let spoken = 0
  let quiet = 0
  let total = 0
  return (rms: number): 'listening' | 'ended' | 'nothing' => {
    total += tickMs
    const loud = rms > Math.max(0.012, floor * 2.5)
    if (loud) { spoken += tickMs; quiet = 0 } else {
      quiet += tickMs
      floor = floor * 0.95 + rms * 0.05
      if (spoken < 200 && quiet > 300) spoken = 0 // a click or a cough is not speech
    }
    if (spoken >= 200) return quiet >= silenceMs ? 'ended' : 'listening'
    return total >= nothingMs ? 'nothing' : 'listening'
  }
}

export interface Recording {
  stream: MediaStream
  /** Loudness right now, 0 to 1. */
  level: () => number
  /** Ends the clip and hands it back. */
  stop: () => Promise<Blob>
  /** Throws the clip away and closes the microphone. */
  cancel: () => void
}

/** Opens the microphone. `onEnd` fires once, when the person has stopped talking (or never started). */
export async function startRecording(onEnd?: (why: 'ended' | 'nothing') => void, silenceMs = SILENCE_MS): Promise<Recording> {
  if (typeof MediaRecorder === 'undefined' || !navigator.mediaDevices?.getUserMedia) throw new Error('this browser cannot record sound')
  let stream: MediaStream
  try { stream = await navigator.mediaDevices.getUserMedia({ audio: true }) } catch (err) {
    const name = (err as Error)?.name
    throw new Error(name === 'NotAllowedError' ? 'the microphone is blocked. Allow it in Windows Settings > Privacy > Microphone'
      : name === 'NotFoundError' ? 'no microphone was found' : err instanceof Error ? err.message : String(err))
  }
  const mimeType = pickRecordingMimeType(type => MediaRecorder.isTypeSupported(type))
  const recorder = new MediaRecorder(stream, mimeType ? { mimeType } : undefined)
  const chunks: BlobPart[] = []
  recorder.ondataavailable = e => { if (e.data.size > 0) chunks.push(e.data) }

  let audio: AudioContext | null = null
  let timer: ReturnType<typeof setInterval> | undefined
  let level = 0
  if (typeof AudioContext !== 'undefined') {
    audio = new AudioContext()
    const analyser = audio.createAnalyser()
    analyser.fftSize = 1024
    audio.createMediaStreamSource(stream).connect(analyser)
    const wave = new Float32Array(analyser.fftSize)
    const ended = createEndDetector(TICK_MS, silenceMs)
    timer = setInterval(() => {
      analyser.getFloatTimeDomainData(wave)
      level = Math.sqrt(wave.reduce((s, v) => s + v * v, 0) / wave.length)
      const state = ended(level)
      if (state !== 'listening' && onEnd) { const tell = onEnd; onEnd = undefined; tell(state) }
    }, TICK_MS)
  }
  const close = () => {
    clearInterval(timer)
    void audio?.close().catch(() => undefined)
    audio = null
    stream.getTracks().forEach(track => track.stop())
  }
  recorder.start()
  return {
    stream,
    level: () => level,
    stop: () => new Promise(resolve => {
      onEnd = undefined
      recorder.onstop = () => { close(); resolve(new Blob(chunks, { type: recorder.mimeType || mimeType || 'audio/webm' })) }
      if (recorder.state === 'inactive') recorder.onstop?.(new Event('stop'))
      else recorder.stop()
    }),
    cancel: () => { onEnd = undefined; recorder.onstop = null; if (recorder.state !== 'inactive') recorder.stop(); close() },
  }
}

export async function transcribe(blob: Blob, model: string, apiKey: string | null | undefined, signal?: AbortSignal): Promise<string> {
  if (blob.size === 0) throw new Error('nothing was recorded')
  const form = new FormData()
  form.append('file', blob, recordingFilename(blob.type))
  form.append('model', model)
  form.append('response_format', 'json')
  const base = import.meta.env.BASE_URL.replace(/\/$/, '')
  const res = await fetch(`${base}/v1/audio/transcriptions`, { method: 'POST', headers: apiKey ? { Authorization: `Bearer ${apiKey}` } : {}, body: form, signal })
  if (!res.ok) {
    const body = await res.json().catch(() => null) as { error?: { message?: string } } | null
    throw new Error(body?.error?.message || `HTTP ${res.status}`)
  }
  return ((await res.json()) as { text?: string }).text?.trim() ?? ''
}
