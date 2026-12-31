import { useState, type CSSProperties } from 'react'

/** The remembered width of a side bar; `SideHandle` changes it. */
export const SIDE_MIN = 180
export const SIDE_MAX = 520

export const clampSide = (w: number, usual: number) => (Number.isFinite(w) ? Math.min(SIDE_MAX, Math.max(SIDE_MIN, Math.round(w))) : usual)

export function useSideWidth(key: string, usual: number) {
  const [width, set] = useState(() => clampSide(parseInt(localStorage.getItem(key) ?? '', 10), usual))
  const save = (w: number) => { const next = clampSide(w, usual); set(next); localStorage.setItem(key, String(next)) }
  // Never more than 40% of a small window, whatever was saved on a big one.
  return { width, save, usual, style: { width, maxWidth: '40vw' } as CSSProperties }
}
