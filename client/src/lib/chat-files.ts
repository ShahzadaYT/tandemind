// Files staged for the next message. The server reads every kind (services/attachment-ingest.ts):
// pictures and video frames come back as "attachment:<sha256>" references, everything else as text.

// Relative, not the `@/` alias: the unit tests run under the standalone vitest config.
import { API_BASE, getToken } from './api'
import type { ChatMessage, MessageFile } from './playground-conversations'

export type AttachmentKind = 'image' | 'video' | 'document' | 'code' | 'audio'
export const MAX_ATTACHMENTS = 10

/** What POST /api/attachments/ingest hands back for one file. */
export interface Ingested {
  id: string
  ref: string
  kind: AttachmentKind
  filename: string
  mime: string
  sizeBytes: number
  estimatedTokens: number
  previewUrl?: string
  width?: number
  height?: number
  durationSec?: number
  frames?: { sha256: string; ref: string; url: string; timestampSec: number }[]
  transcript?: string
  extractedText?: string
  pageCount?: number
  truncated?: boolean
  warnings?: string[]
}

export interface Staged {
  id: string
  name: string
  size: number
  /** Object URL of a picture, shown while the server is still reading it. */
  preview?: string
  /** Undefined while the server is reading the file. */
  file?: Ingested
  abort: AbortController
}

export async function ingest(file: File, target: 'local' | 'cloud', signal: AbortSignal, keep = false, here = false): Promise<Ingested> {
  const form = new FormData()
  form.append('files', file, file.name)
  const token = getToken()
  const res = await fetch(`${API_BASE}/api/attachments/ingest?targetMode=${target}${keep ? '&keep=1' : ''}${here ? '&private=1' : ''}`, {
    method: 'POST', body: form, signal, headers: token ? { Authorization: `Bearer ${token}` } : {},
  })
  const body = await res.json().catch(() => null) as { attachments?: Ingested[]; error?: { message?: string } } | null
  const done = body?.attachments?.[0]
  if (!res.ok || !done) throw new Error(body?.error?.message ?? `${file.name} could not be read (HTTP ${res.status}).`)
  return done
}

/** Every picture a file adds to the message: itself, or the frames of a video. */
export const imageRefs = (f: Ingested): string[] => (f.kind === 'image' ? [f.ref] : f.frames?.map(x => x.ref) ?? [])

/** The part of a file that is saved with the message. */
export function toMessageFile(f: Ingested): MessageFile {
  const text = f.transcript ?? f.extractedText
  return {
    id: f.id, kind: f.kind, filename: f.filename, sizeBytes: f.sizeBytes, estimatedTokens: f.estimatedTokens,
    ...(f.durationSec !== undefined ? { durationSec: f.durationSec } : {}),
    ...(f.pageCount !== undefined ? { pageCount: f.pageCount } : {}),
    ...(f.frames?.length ? { frameTimes: f.frames.map(x => x.timestampSec) } : {}),
    ...(imageRefs(f).length ? { imageCount: imageRefs(f).length } : {}),
    ...(text ? { text } : {}),
    ...(f.truncated ? { truncated: true } : {}),
  }
}

export const clock = (s: number) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`

export function formatBytes(bytes: number): string {
  if (bytes >= 1_000_000) return `${Math.round(bytes / 100_000) / 10} MB`
  return `${Math.max(1, Math.round(bytes / 1000))} KB`
}

export const formatTokens = (n: number) => (n >= 1000 ? `${(n / 1000).toFixed(n >= 10_000 ? 0 : 1)}k` : String(n))

/** One line about a file: "8 frames · 0:42", "~4.2k tok", "1.2 MB". */
export function describeFile(f: Pick<MessageFile, 'kind' | 'sizeBytes' | 'estimatedTokens' | 'durationSec' | 'pageCount' | 'frameTimes'>): string {
  if (f.kind === 'video') return [f.frameTimes?.length && `${f.frameTimes.length} frames`, f.durationSec !== undefined && clock(f.durationSec)].filter(Boolean).join(' · ')
  if (f.kind === 'audio') return f.durationSec !== undefined ? clock(f.durationSec) : 'Audio'
  if (f.kind === 'image') return f.sizeBytes ? formatBytes(f.sizeBytes) : 'Picture'
  return [f.pageCount && `${f.pageCount} ${f.pageCount === 1 ? 'page' : 'pages'}`, `~${formatTokens(f.estimatedTokens ?? 0)} tok`].filter(Boolean).join(' · ')
}

// The fence is wider than any run of backticks in the file, so pasted markdown cannot break out of it.
function fenced(text: string): string {
  const longest = Math.max(0, ...[...text.matchAll(/`+/g)].map(m => m[0].length))
  const fence = '`'.repeat(Math.max(3, longest + 1))
  return `${fence}\n${text.replace(/\s+$/, '')}\n${fence}`
}

/** What the model reads for one message: the typed text, then every file, labelled. */
export function requestText(message: Pick<ChatMessage, 'content' | 'files'>): string {
  let image = 0
  const files = (message.files ?? []).map(f => {
    const first = image + 1
    image += f.imageCount ?? 0
    const pictures = !f.imageCount ? '' : f.kind === 'video'
      ? `Pictures ${first} to ${image} are frames of it, taken at ${f.frameTimes?.map(clock).join(', ')}.`
      : `It is picture ${first}.`
    const label = `[File: ${f.filename}${f.durationSec !== undefined ? `, ${clock(f.durationSec)} long` : ''}${f.pageCount ? `, ${f.pageCount} pages` : ''}${f.truncated ? ', shortened' : ''}] ${pictures}`.trim()
    if (!f.text) return label
    return `${label}${f.kind === 'video' || f.kind === 'audio' ? '\nWhat is said in it:' : ''}\n${fenced(f.text)}`
  })
  return [message.content.trim(), ...files].filter(Boolean).join('\n\n')
}

/** OpenAI multimodal content parts, exactly as the proxy expects them. */
export type ContentPart =
  | { type: 'text'; text: string }
  | { type: 'image_url'; image_url: { url: string } }

/** A plain string without pictures, the OpenAI multimodal array with them. */
export function toMessageContent(text: string, images: string[] = []): string | ContentPart[] {
  if (images.length === 0) return text
  return [
    ...(text ? [{ type: 'text' as const, text }] : []),
    ...images.map(url => ({ type: 'image_url' as const, image_url: { url } })),
  ]
}

// ponytail: an estimate (3.6 characters per token, 1000 per picture), close enough for a meter.
export function estimateTokens(messages: Pick<ChatMessage, 'content' | 'files' | 'images'>[]): number {
  return messages.reduce((sum, m) => sum + Math.ceil(requestText(m).length / 3.6) + (m.images?.length ?? 0) * 1000, 0)
}
