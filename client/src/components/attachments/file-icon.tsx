import { AudioLines, FileCode2, FileText, Film, Image } from 'lucide-react'

const ICONS = { image: Image, video: Film, audio: AudioLines, code: FileCode2, document: FileText }

export function FileIcon({ kind, className }: { kind: string; className?: string }) {
  const Icon = ICONS[kind as keyof typeof ICONS] ?? FileText
  return <Icon className={className} aria-hidden />
}
