// Reading answers aloud. The voices of Windows by default: free, instant, nothing leaves the PC.
// A cloud voice (POST /api/voice/tts) only when the person picked it; the server refuses it in Local only.

import { API_BASE, getToken } from './api'

export const VOICE_KEY = 'voice.name'
export const CLOUD_VOICE = 'cloud'
export const READ_SEARCH_KEY = 'voice.readSearch'

export function systemVoices(): SpeechSynthesisVoice[] {
  if (typeof speechSynthesis === 'undefined') return []
  return speechSynthesis.getVoices().filter(v => v.localService)
}

export const chosenVoice = () => { try { return localStorage.getItem(VOICE_KEY) ?? '' } catch { return '' } }
/** While a Private chat is open its answers are read aloud by a voice of this PC, also when a cloud voice is chosen. */
let voiceHere = false
export const keepVoiceHere = (on: boolean) => { voiceHere = on }
export const canSpeak = () => typeof speechSynthesis !== 'undefined'

/** Markdown as a person would read it out: no code, links, tables, marks or source numbers. */
export function spokenText(markdown: string): string {
  return markdown
    .replace(/```[\s\S]*?(```|$)/g, '\n')
    .replace(/^\s*\|.*\|\s*$/gm, '')
    .replace(/!\[[^\]]*\]\([^)]*\)/g, '')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/\[\d+\]/g, '')
    .replace(/https?:\/\/\S+/g, '')
    .replace(/<[^>]+>/g, '')
    .replace(/^\s*(#{1,6}|[-*+>]|\d+[.)])\s+/gm, '')
    .replace(/[*_~`]+/g, '')
    .replace(/\p{Extended_Pictographic}/gu, '')
    .split('\n').map(l => l.trim()).filter(Boolean)
    .map(l => (/[.!?:;,…。！？]$/.test(l) ? l : `${l}.`))
    .join(' ').replace(/\s+([.,!?])/g, '$1').replace(/\s+/g, ' ').trim()
}

/** The first whole sentence of a growing text and the rest, or null while there is none (or code is still open). */
export function nextSentence(text: string): [string, string] | null {
  const m = /^[\s\S]*?(?:[.!?…]["')\]]?(?=\s)|[。！？]|\n\n)/.exec(text)
  if (!m || (m[0].match(/```/g)?.length ?? 0) % 2 || (/^\s*```/.test(text) && !/```[\s\S]*```/.test(text))) return null
  return [m[0], text.slice(m[0].length)]
}

async function cloudAudio(text: string, signal: AbortSignal): Promise<Blob> {
  const token = getToken()
  const res = await fetch(`${API_BASE}/api/voice/tts`, {
    method: 'POST', signal, body: JSON.stringify({ text }),
    headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
  })
  if (!res.ok) throw new Error(((await res.json().catch(() => null)) as { error?: { message?: string } } | null)?.error?.message ?? `HTTP ${res.status}`)
  return res.blob()
}

function playCloud(text: string, signal: AbortSignal): Promise<void> {
  return cloudAudio(text, signal).then(blob => new Promise<void>((resolve, reject) => {
    const url = URL.createObjectURL(blob)
    const audio = new Audio(url)
    const end = () => { audio.pause(); URL.revokeObjectURL(url); resolve() }
    signal.addEventListener('abort', end, { once: true })
    audio.onended = end
    audio.onerror = () => { URL.revokeObjectURL(url); reject(new Error('the sound could not be played')) }
    audio.play().catch(reject)
  }))
}

function playSystem(text: string, signal: AbortSignal): Promise<void> {
  return new Promise(resolve => {
    const u = new SpeechSynthesisUtterance(text)
    const name = chosenVoice()
    const voices = systemVoices()
    const lang = navigator.language.toLowerCase()
    const mine = voices.filter(v => v.lang.toLowerCase().startsWith(lang.slice(0, 2)))
    u.voice = voices.find(v => v.name === name) ?? mine.find(v => /natural/i.test(v.name)) ?? mine.find(v => v.lang.toLowerCase() === lang) ?? mine[0] ?? null
    if (u.voice) u.lang = u.voice.lang
    // Windows sometimes never reports the end of a sentence; do not wait for it forever.
    const limit = setTimeout(done, 4000 + text.length * 150)
    function done() { clearTimeout(limit); resolve() }
    u.onend = done
    u.onerror = done
    signal.addEventListener('abort', () => { speechSynthesis.cancel(); done() }, { once: true })
    speechSynthesis.speak(u)
  })
}

/** Reads text aloud as it arrives, sentence by sentence. One at a time: a new one silences the last. */
let current: Speaker | null = null
export class Speaker {
  private rest = ''
  private queue: string[] = []
  private closed = false
  private playing = false
  private readonly stopper = new AbortController()
  private resolve!: () => void
  /** Settles when everything has been said, or it was stopped. */
  readonly done = new Promise<void>(r => { this.resolve = r })
  private readonly onStart?: () => void
  private readonly onError?: (e: Error) => void

  constructor(onStart?: () => void, onError?: (e: Error) => void) {
    this.onStart = onStart
    this.onError = onError
    current?.stop()
    current = this // eslint-disable-line @typescript-eslint/no-this-alias -- the one that is speaking
  }

  push(delta: string) {
    this.rest += delta
    for (let cut = nextSentence(this.rest); cut; cut = nextSentence(this.rest)) { this.add(cut[0]); this.rest = cut[1] }
  }

  finish() { this.add(this.rest); this.rest = ''; this.closed = true; void this.play() }

  stop() { this.queue = []; this.closed = true; this.stopper.abort(); this.resolve() }

  private add(text: string) { const s = spokenText(text); if (/[\p{L}\p{N}]/u.test(s)) { this.queue.push(s); void this.play() } }

  private async play() {
    if (this.playing) return
    this.playing = true
    while (this.queue.length && !this.stopper.signal.aborted) {
      const text = this.queue.shift()!
      this.onStart?.()
      try { await (chosenVoice() === CLOUD_VOICE && !voiceHere ? playCloud : playSystem)(text, this.stopper.signal) } catch (e) {
        if (!this.stopper.signal.aborted) { this.onError?.(e as Error); this.stop() }
      }
    }
    this.playing = false
    if (this.closed && !this.queue.length) this.resolve()
  }
}
