import type { CardHolder } from '@/hooks/use-chat-models'

const minutes = (sec: number) => (sec < 90 ? `${Math.max(1, Math.round(sec))} s` : `${Math.round(sec / 60)} min`)

/** How long another program has had the graphics card, and how long it usually takes. */
export function cardTime(card: CardHolder, now = Date.now()): string {
  const gone = Math.max(0, (now - card.since) / 1000)
  return card.usualSec && card.usualSec > gone ? `${minutes(gone)} so far, usually about ${minutes(card.usualSec)}` : `${minutes(gone)} so far`
}
