import { useEffect, useRef } from 'react'

// What the sidebar, the command palette and the keyboard ask of the open Chat page.
export type ChatCommand =
  | { do: 'new' }
  | { do: 'agent'; id: string } | { do: 'open'; id: number }
  | { do: 'renamed'; id: number; title: string }
  | { do: 'deleted'; id: number }
  | { do: 'dictate' }
  | { do: 'voice-search' }
  | { do: 'inspector' }

const EVENT = 'tandemind:chat'
export const chatCommand = (detail: ChatCommand) => { window.dispatchEvent(new CustomEvent(EVENT, { detail })) }

export function useChatCommands(handle: (c: ChatCommand) => void) {
  const latest = useRef(handle)
  useEffect(() => { latest.current = handle })
  useEffect(() => {
    const on = (e: Event) => latest.current((e as CustomEvent<ChatCommand>).detail)
    window.addEventListener(EVENT, on)
    return () => window.removeEventListener(EVENT, on)
  }, [])
}

/** Opens the sidebar on a narrow window, where it is a drawer. */
export const MENU_EVENT = 'tandemind:menu'
export const openMenu = () => { window.dispatchEvent(new Event(MENU_EVENT)) }
