import { useEffect, useState, type ReactNode, type RefObject } from 'react'
import { ArrowUp, Camera, CircleAlert, Globe, Loader2, Mic, Paperclip, ScanSearch, Square, X } from 'lucide-react'
import { AttachmentTray } from '@/components/attachments/attachment-tray'
import { CaptureModal } from '@/components/attachments/capture-modal'
import { VadWaveform } from '@/components/voice/vad-waveform'
import { useI18n } from '@/i18n'
import type { Staged } from '@/lib/chat-files'
import type { useDictation } from '@/hooks/use-dictation'
import { autoSend } from '@/lib/voice'

const TOOL = 'inline-flex h-9 shrink-0 items-center gap-1.5 rounded-lg px-2.5 text-[13px] text-muted-foreground transition-colors hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:pointer-events-none disabled:opacity-50 pointer-coarse:h-11'

export function MultimodalComposer({
  inputRef, fileRef, value, onChange, files, onFiles, onRemoveFile, accept, used, context, warning, busy, onSend, onStop, webSearch, voice, label, sendLabel, blocked = false, className = '', children,
}: {
  inputRef: RefObject<HTMLTextAreaElement | null>
  fileRef: RefObject<HTMLInputElement | null>
  value: string
  onChange: (v: string) => void
  files: Staged[]
  onFiles: (files: File[]) => void
  onRemoveFile: (id: string) => void
  accept: string
  used: number
  context?: number
  warning?: string
  busy: boolean
  onSend: () => void
  onStop: () => void
  /** Left out where the page has its own way to search: the Web search and Voice search buttons are not shown. */
  webSearch?: { on: boolean; toggle: () => void; unavailable?: string }
  voice: ReturnType<typeof useDictation>
  /** Shown in the empty box and read out as its name */
  label?: string
  /** What the send button says, if not Send */
  sendLabel?: string
  /** Something else is still missing before this can be sent */
  blocked?: boolean
  className?: string
  /** A row between the text and the buttons */
  children?: ReactNode
}) {
  const { t } = useI18n()
  const name = label ?? t('playground.inputPlaceholder')
  const [capture, setCapture] = useState(false)
  const reading = files.some(f => !f.file)
  const recording = voice.phase === 'recording'
  const canSend = (value.trim().length > 0 || files.length > 0) && !reading && !blocked && voice.phase === 'idle'

  // Grows with the text up to 200px, then scrolls.
  useEffect(() => {
    const el = inputRef.current
    if (!el) return
    el.style.height = 'auto'
    el.style.height = `${Math.min(200, Math.max(44, el.scrollHeight))}px`
  }, [value, recording, inputRef])

  useEffect(() => {
    if (!recording) return
    const on = (e: KeyboardEvent) => {
      if (e.key === 'Escape') { e.preventDefault(); voice.cancel() }
      else if (e.key === 'Enter' && !(e.target as HTMLElement).closest?.('button')) { e.preventDefault(); void voice.finish() }
    }
    window.addEventListener('keydown', on)
    return () => window.removeEventListener('keydown', on)
  }, [recording, voice])

  return (
    <div className={`mx-auto w-full max-w-[772px] shrink-0 px-4 pb-4 pt-1 ${className}`}>
      {warning && <p className="mb-2 flex items-start gap-1.5 text-xs text-amber-700 dark:text-amber-400"><CircleAlert className="mt-px size-3.5 shrink-0" aria-hidden />{warning}</p>}
      <div data-testid="composer" className="rounded-2xl border border-[var(--composer-border)] bg-[var(--composer-bg)] shadow-lg transition-[border-color] focus-within:border-ring/60 motion-reduce:transition-none">
        <AttachmentTray files={files} onRemove={onRemoveFile} used={used} context={context} />
        <input ref={fileRef} type="file" multiple accept={accept} className="hidden" onChange={e => { onFiles([...(e.target.files ?? [])]); e.target.value = '' }} />
        {recording && voice.stream ? (
          <div className="flex h-[52px] items-center gap-3 px-4" role="status">
            <span className="size-2.5 shrink-0 animate-pulse rounded-full bg-destructive motion-reduce:animate-none" aria-hidden />
            <VadWaveform stream={voice.stream} className="h-9 min-w-0 flex-1 text-primary" />
            <span className="shrink-0 text-xs text-muted-foreground">{voice.kind === 'search' ? 'Ask your question' : autoSend() ? 'Listening. Sends when you stop talking' : 'Listening. Press Send when you are done'}</span>
            <button type="button" onClick={voice.cancel} aria-label="Cancel recording" className={TOOL}><X className="size-4" /></button>
          </div>
        ) : (
          <textarea
            ref={inputRef}
            value={value}
            rows={1}
            aria-label={name}
            placeholder={voice.phase === 'transcribing' ? 'Writing down what you said…' : name}
            onChange={e => onChange(e.target.value)}
            onKeyDown={e => { if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); if (canSend && !busy) onSend() } }}
            onPaste={e => { const f = [...e.clipboardData.files]; if (f.length) { e.preventDefault(); onFiles(f) } }}
            className="block max-h-[200px] min-h-[44px] w-full resize-none bg-transparent px-4 pb-1.5 pt-3.5 text-[0.90625rem] leading-relaxed outline-none placeholder:text-muted-foreground"
          />
        )}
        {children}
        <div className="flex items-center gap-0.5 p-2" role="toolbar" aria-label="Message tools">
          <button type="button" className={TOOL} onClick={() => fileRef.current?.click()} aria-label={t('playground.attach')} title="Add photos, videos, documents, code or sound"><Paperclip className="size-4.5" aria-hidden /><span className="hidden sm:inline">Attach</span></button>
          <button type="button" className={TOOL} onClick={() => setCapture(true)} aria-label="Take a picture of a screen, a window or your webcam" title="Take a picture of a screen, a window or your webcam"><Camera className="size-4.5" aria-hidden /><span className="hidden sm:inline">Capture</span></button>
          {webSearch && <button type="button" aria-pressed={webSearch.on} aria-label={t('search.playgroundToggle')} onClick={webSearch.toggle} title={webSearch.unavailable ?? 'Look things up on the web before answering'}
            className={`${TOOL} aria-pressed:bg-sky-500/15 aria-pressed:text-sky-700 dark:aria-pressed:text-sky-300`}><Globe className="size-4.5" aria-hidden /><span className="hidden sm:inline">Web search</span></button>}
          <span className="flex-1" />
          <button type="button" data-phase={voice.kind === 'dictate' ? voice.phase : 'idle'} aria-label="Dictate" aria-pressed={recording && voice.kind === 'dictate'} title={recording ? 'Stop and only write it down, to change it first' : 'Dictate (Ctrl+Shift+M)'} disabled={voice.phase === 'transcribing' || (recording && voice.kind === 'search')} onClick={() => voice.toggle('dictate')} className={`${TOOL} aria-pressed:bg-destructive/15 aria-pressed:text-destructive`}>
            {voice.phase === 'transcribing' && voice.kind === 'dictate' ? <Loader2 className="size-4.5 animate-spin motion-reduce:animate-none" /> : <Mic className="size-4.5" />}
          </button>
          {webSearch && <button type="button" aria-label="Voice search" aria-pressed={recording && voice.kind === 'search'} title="Voice search: ask out loud, get an answer from the web (Ctrl+Shift+V)" disabled={busy || voice.phase === 'transcribing' || (recording && voice.kind === 'dictate')} onClick={() => voice.toggle('search')} className={`${TOOL} aria-pressed:bg-sky-500/15 aria-pressed:text-sky-700 dark:aria-pressed:text-sky-300`}>
            {voice.phase === 'transcribing' && voice.kind === 'search' ? <Loader2 className="size-4.5 animate-spin motion-reduce:animate-none" /> : <ScanSearch className="size-4.5" />}
          </button>}
          {busy ? (
            <button type="button" onClick={onStop} className="ms-1 inline-flex h-9 items-center gap-1.5 rounded-full bg-foreground px-4 text-[13px] font-medium text-background hover:opacity-90 focus-visible:outline-none focus-visible:ring-3 focus-visible:ring-ring/50 pointer-coarse:h-11"><Square className="size-3 fill-current" aria-hidden />Stop</button>
          ) : (
            <button type="button" disabled={!canSend && !recording} onClick={recording ? () => void voice.finish() : onSend} aria-label={sendLabel ?? t('playground.send')} className="ms-1 inline-flex h-9 items-center gap-1.5 rounded-full bg-primary px-4 text-[13px] font-medium text-primary-foreground transition-opacity hover:opacity-90 focus-visible:outline-none focus-visible:ring-3 focus-visible:ring-ring/50 disabled:opacity-40 pointer-coarse:h-11 motion-reduce:transition-none">
              {reading ? <Loader2 className="size-4 animate-spin motion-reduce:animate-none" aria-hidden /> : <ArrowUp className="size-4" aria-hidden />}<span className="max-sm:sr-only">{reading ? 'Reading…' : sendLabel ?? 'Send'}</span>
            </button>
          )}
        </div>
      </div>
      {capture && <CaptureModal onClose={() => setCapture(false)} onFile={f => onFiles([f])} />}
    </div>
  )
}
