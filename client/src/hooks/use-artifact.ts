import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { ARTIFACT_PANEL_TRANSITION_MS } from '@/components/playground/artifact-panel'
import { extractArtifacts, type Artifact, type ArtifactKind } from '@/lib/artifacts'
import { ARTIFACT_WIDTH_STORAGE_KEY, clampArtifactWidth, readArtifactWidth } from '@/lib/artifact-panel-size'
import type { ChatMessage } from '@/lib/playground-conversations'

/** Runnable code of a reply (HTML, SVG) in its side panel. A reply that finishes with some opens it by itself, once. */
export function useArtifact(messages: ChatMessage[], busy: boolean) {
  const [artifact, setArtifact] = useState<Artifact | null>(null)
  // The panel stays mounted while it slides shut.
  const [open, setOpen] = useState(false)
  const [width, setWidth] = useState(() => readArtifactWidth(localStorage.getItem(ARTIFACT_WIDTH_STORAGE_KEY), window.innerWidth))
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  useEffect(() => () => clearTimeout(timer.current), [])

  const show = useCallback((a: Artifact) => { clearTimeout(timer.current); setArtifact(a); setOpen(true) }, [])
  const close = () => { setOpen(false); clearTimeout(timer.current); timer.current = setTimeout(() => setArtifact(null), ARTIFACT_PANEL_TRANSITION_MS) }

  const wasBusy = useRef(false)
  useEffect(() => {
    if (busy) { wasBusy.current = true; return }
    if (!wasBusy.current) return
    wasBusy.current = false
    const last = messages.at(-1)
    const found = last?.role === 'assistant' && !last.isError ? extractArtifacts(last.content, messages.length - 1)[0] : undefined
    if (!found) return
    const later = setTimeout(() => show(found), 0)
    return () => clearTimeout(later)
  }, [busy, messages, show])

  const host = useMemo(() => ({
    activeCode: artifact?.code ?? null,
    open: (kind: ArtifactKind, language: string, code: string) => show({
      id: `manual:${code.length}:${code.slice(0, 40)}`, kind, language, code,
      title: /<title[^>]*>([^<]{1,120})<\/title>/i.exec(code)?.[1]?.trim() ?? null,
      filename: kind === 'svg' ? 'artifact.svg' : 'artifact.html',
    }),
  }), [artifact?.code, show])

  return {
    artifact, open, width, setWidth, show, close, host,
    commitWidth: (w: number) => { const next = clampArtifactWidth(w, window.innerWidth); setWidth(next); localStorage.setItem(ARTIFACT_WIDTH_STORAGE_KEY, String(next)) },
  }
}
