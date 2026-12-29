import { useState } from 'react'

/** Room for the panel beside the chat; below this it lies over it. */
export const wide = () => window.matchMedia('(min-width: 1280px)').matches

/** Remembers whether the inspector is open; on a narrow window it always starts closed. */
export function useInspector(key: string) {
  const [open, setOpen] = useState(() => localStorage.getItem(key) === 'true' && wide())
  const set = (v: boolean) => { setOpen(v); localStorage.setItem(key, String(v)) }
  return { open, toggle: () => set(!open), close: () => set(false) }
}
