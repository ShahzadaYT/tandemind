import { useEffect, useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Check, Download, Loader2 } from 'lucide-react'
import { ModelCombobox } from '@/components/model-combobox'
import { Button } from '@/components/ui/button'
import { Dialog, DialogDescription, DialogPopup, DialogTitle } from '@/components/ui/dialog'
import { Switch } from '@/components/ui/switch'
import { speechModel, useVoiceStatus } from '@/hooks/use-dictation'
import { apiFetch } from '@/lib/api'
import { DICTATION_MODEL_STORAGE_KEY, resolveDictationModel, transcriptionOptions, type TranscriptionModelRow } from '@/lib/transcription'
import { CLOUD_VOICE, READ_SEARCH_KEY, VOICE_KEY, chosenVoice, systemVoices } from '@/lib/tts'
import { AUTO_SEND_KEY, autoSend } from '@/lib/voice'

const MB = 1024 * 1024
const SETS = [
  { id: 'fast', name: 'Fast', text: 'English and 24 other European languages. The quickest.' },
  { id: 'all', name: 'All languages', text: 'Every language, about half as fast.' },
] as const

/** The speech model on this PC: pick one, watch it download. */
export function SpeechSetup() {
  const qc = useQueryClient()
  const { data } = useVoiceStatus()
  const install = useMutation({
    mutationFn: (model: 'fast' | 'all') => apiFetch('/api/voice/install-whisper', { method: 'POST', body: JSON.stringify({ model }) }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['voice-status'] }),
  })
  const w = data?.localWhisper
  if (!w) return null
  if (!w.supported) return <p className="text-xs text-muted-foreground">Speech recognition cannot run on this PC. Add a cloud key under Models to use your voice.</p>
  const d = w.downloading
  return (
    <div className="space-y-2">
      {SETS.map(s => {
        const have = w.installed && w.kind === s.id
        return (
          <div key={s.id} className="flex items-center gap-3 rounded-xl border p-3">
            <span className="min-w-0 flex-1"><span className="block text-[13px] font-medium">{s.name}</span><span className="block text-xs text-muted-foreground">{s.text}</span></span>
            {have
              ? <span className="inline-flex shrink-0 items-center gap-1 text-xs text-emerald-700 dark:text-emerald-400"><Check className="size-3.5" aria-hidden />In use</span>
              : <Button size="sm" variant={s.id === 'fast' && !w.installed ? 'default' : 'outline'} disabled={!!d || install.isPending} onClick={() => install.mutate(s.id)}><Download />{Math.round(w.downloadBytes[s.id] / MB)} MB</Button>}
          </div>
        )
      })}
      {d && (
        <div role="status" className="space-y-1.5 text-xs text-muted-foreground tabular-nums">
          <p className="flex items-center gap-1.5"><Loader2 className="size-3.5 animate-spin motion-reduce:animate-none" aria-hidden />Downloading: {Math.round(d.bytes / MB)} of {Math.round(d.total / MB)} MB</p>
          <progress className="h-1.5 w-full accent-primary" value={d.bytes} max={d.total || 1} aria-label="Download" />
        </div>
      )}
      {w.error && <p role="alert" className="text-xs text-destructive">{w.error}</p>}
      <p className="text-xs text-muted-foreground">Runs on the processor of this PC. It uses no memory while you are not speaking, and your voice stays here.</p>
    </div>
  )
}

export function SpeechSetupDialog({ onClose }: { onClose: () => void }) {
  const ready = useVoiceStatus().data?.localWhisper.installed
  return (
    <Dialog open onOpenChange={o => { if (!o) onClose() }}>
      <DialogPopup className="space-y-4">
        <div className="space-y-1"><DialogTitle>{ready ? 'Your voice is ready to use' : 'Talk instead of typing'}</DialogTitle>
          <DialogDescription>{ready ? 'Close this and press the microphone.' : 'This needs one download, once. After that it works without the internet.'}</DialogDescription></div>
        <SpeechSetup />
        <Button variant={ready ? 'default' : 'outline'} className="w-full" onClick={onClose}>{ready ? 'Done' : 'Close'}</Button>
      </DialogPopup>
    </Dialog>
  )
}

const LABEL = 'block text-xs font-medium'

/** Voice part of the settings panel: what listens, and what reads aloud. */
export function VoiceSettings() {
  const { data: status } = useVoiceStatus()
  const { data: media } = useQuery<{ models: TranscriptionModelRow[] }>({ queryKey: ['media'], queryFn: () => apiFetch('/api/media') })
  const [model, setModel] = useState(speechModel)
  const [voice, setVoice] = useState(chosenVoice)
  const [readSearch, setReadSearch] = useState(() => localStorage.getItem(READ_SEARCH_KEY) === '1')
  const [sends, setSends] = useState(autoSend)
  const [voices, setVoices] = useState(systemVoices)
  useEffect(() => {
    if (typeof speechSynthesis === 'undefined') return
    // Windows hands the list over a moment after the page has loaded.
    const load = () => setVoices(systemVoices())
    load()
    speechSynthesis.addEventListener?.('voiceschanged', load)
    return () => speechSynthesis.removeEventListener?.('voiceschanged', load)
  }, [])
  const rows = media?.models ?? []
  const options = transcriptionOptions(rows, status?.localWhisper.installed ? 'This PC' : 'Automatic')
  return (
    <section className="space-y-3" aria-label="Voice">
      <h3 className={LABEL}>Voice</h3>
      <SpeechSetup />
      {options.length > 1 && !status?.localOnly && (
        <div className="space-y-1.5"><span className={LABEL}>Who writes down what you say</span>
          <ModelCombobox value={resolveDictationModel(model, rows)} options={options} onSelect={v => { setModel(v); localStorage.setItem(DICTATION_MODEL_STORAGE_KEY, v) }} ariaLabel="Who writes down what you say" placeholder="Search" emptyText="Nothing found" align="end"
            triggerClassName="flex h-9 w-full items-center justify-between gap-2 whitespace-nowrap rounded-lg border border-input bg-transparent px-3 text-sm outline-none hover:bg-muted/50 focus-visible:ring-2 focus-visible:ring-ring" />
        </div>
      )}
      <label className="block space-y-1.5"><span className={LABEL}>Voice that reads aloud</span>
        <select value={voice} onChange={e => { setVoice(e.target.value); localStorage.setItem(VOICE_KEY, e.target.value) }} className="h-9 w-full rounded-lg border border-input bg-background px-2 text-sm outline-none focus-visible:ring-2 focus-visible:ring-ring">
          <option value="">Best voice on this PC</option>
          {voices.map(v => <option key={v.name} value={v.name}>{v.name.replace(/^Microsoft /, '')}</option>)}
          {status?.ttsAvailable && !status.localOnly && <option value={CLOUD_VOICE}>Cloud voice (sends the text out)</option>}
        </select>
      </label>
      <label className="flex items-center gap-2 text-xs"><span className="flex-1">Send what I say when I stop talking</span>
        <Switch size="sm" checked={sends} onCheckedChange={on => { setSends(on); localStorage.setItem(AUTO_SEND_KEY, on ? '1' : '0') }} /></label>
      <label className="flex items-center gap-2 text-xs"><span className="flex-1">Read voice search answers aloud</span>
        <Switch size="sm" checked={readSearch} onCheckedChange={on => { setReadSearch(on); localStorage.setItem(READ_SEARCH_KEY, on ? '1' : '0') }} /></label>
    </section>
  )
}
