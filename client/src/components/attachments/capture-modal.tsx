import { useEffect, useRef, useState } from 'react'
import { Camera, Loader2, Monitor } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Dialog, DialogPopup, DialogTitle } from '@/components/ui/dialog'

interface Source { id: string; name: string; dataUrl: string }
// The desktop app hands over a picture of each screen and window (desktop/src/preload.ts).
const listSources = () => (window as Window & { __TANDEMIND_CAPTURE__?: () => Promise<Source[]> }).__TANDEMIND_CAPTURE__

const stamp = () => new Date().toTimeString().slice(0, 8).replaceAll(':', '.')

async function grab(video: HTMLVideoElement, name: string): Promise<File> {
  const canvas = document.createElement('canvas')
  canvas.width = video.videoWidth
  canvas.height = video.videoHeight
  canvas.getContext('2d')!.drawImage(video, 0, 0)
  const blob = await new Promise<Blob | null>(r => canvas.toBlob(r, 'image/png'))
  if (!blob) throw new Error('the picture could not be taken')
  return new File([blob], name, { type: 'image/png' })
}

/** A picture of a screen, a window, or the webcam, added to the message. */
export function CaptureModal({ onClose, onFile }: { onClose: () => void; onFile: (f: File) => void }) {
  const [mode, setMode] = useState<'screen' | 'webcam'>('screen')
  const [sources, setSources] = useState<Source[] | null>(null)
  const [error, setError] = useState('')
  const [live, setLive] = useState(false)
  const video = useRef<HTMLVideoElement>(null)
  const list = listSources()

  useEffect(() => {
    if (mode !== 'screen' || !list) return
    let on = true
    list().then(s => { if (on) setSources(s) }).catch(e => { if (on) setError(String(e?.message ?? e)) })
    return () => { on = false }
  }, [mode, list])

  useEffect(() => {
    if (mode !== 'webcam') return
    let stream: MediaStream | null = null
    let on = true
    navigator.mediaDevices.getUserMedia({ video: { width: { ideal: 1920 } } }).then(async s => {
      if (!on) { s.getTracks().forEach(t => t.stop()); return }
      stream = s
      video.current!.srcObject = s
      await video.current!.play()
      setLive(true)
    }).catch(e => { if (on) setError(e?.name === 'NotFoundError' ? 'No webcam was found.' : `The webcam could not be opened: ${e?.message ?? e}`) })
    return () => { on = false; setLive(false); stream?.getTracks().forEach(t => t.stop()) }
  }, [mode])

  const finish = (file: File) => { onFile(file); onClose() }
  const shareScreen = async () => {
    const stream = await navigator.mediaDevices.getDisplayMedia({ video: true })
    try {
      const v = document.createElement('video')
      v.srcObject = stream
      await v.play()
      finish(await grab(v, `screen ${stamp()}.png`))
    } finally { stream.getTracks().forEach(t => t.stop()) }
  }

  return (
    <Dialog open onOpenChange={open => { if (!open) onClose() }}>
      <DialogPopup maxWidth="max-w-3xl" className="space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <DialogTitle>Take a picture</DialogTitle>
          <div role="group" aria-label="What to take a picture of" className="flex gap-1 rounded-lg bg-muted p-1">
            {([['screen', 'Screen or window', Monitor], ['webcam', 'Webcam', Camera]] as const).map(([id, label, Icon]) => (
              <button key={id} type="button" aria-pressed={mode === id} onClick={() => { setError(''); setMode(id) }}
                className="inline-flex min-h-8 items-center gap-1.5 rounded-md px-3 text-sm text-muted-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring aria-pressed:bg-background aria-pressed:text-foreground aria-pressed:shadow-sm">
                <Icon className="size-4" aria-hidden />{label}
              </button>
            ))}
          </div>
        </div>
        {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
        {mode === 'webcam' ? (
          <>
            <video ref={video} muted playsInline aria-label="Webcam picture" className="aspect-video w-full rounded-xl bg-muted object-contain" />
            <Button disabled={!live} onClick={() => { void grab(video.current!, `webcam ${stamp()}.png`).then(finish) }}><Camera />Take the picture</Button>
          </>
        ) : list ? (
          sources ? (
            <ul className="grid grid-cols-2 gap-3 sm:grid-cols-3" aria-label="Screens and windows">
              {sources.map(s => (
                <li key={s.id}>
                  <button type="button" className="group block w-full rounded-xl border p-1.5 text-start hover:border-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                    onClick={() => { void fetch(s.dataUrl).then(r => r.blob()).then(b => finish(new File([b], `${s.name.replace(/[\\/:*?"<>|]/g, ' ').slice(0, 60).trim() || 'screen'}.png`, { type: 'image/png' }))) }}>
                    <img src={s.dataUrl} alt="" className="aspect-video w-full rounded-lg bg-muted object-contain" />
                    <span className="mt-1.5 block truncate px-1 text-xs" title={s.name}>{s.name}</span>
                  </button>
                </li>
              ))}
            </ul>
          ) : !error && <p className="flex items-center gap-2 text-sm text-muted-foreground" role="status"><Loader2 className="size-4 animate-spin motion-reduce:animate-none" aria-hidden />Looking at your screens…</p>
        ) : (
          <Button onClick={() => { void shareScreen().catch(e => { if (e?.name !== 'NotAllowedError') setError(String(e?.message ?? e)) }) }}><Monitor />Choose a screen or window</Button>
        )}
      </DialogPopup>
    </Dialog>
  )
}
