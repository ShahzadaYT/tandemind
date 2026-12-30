import { useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { apiFetch } from '@/lib/api'

// One update, shown in two places: the corner notice and Settings > General.

const AUTO_KEY = 'update.auto'
export const autoCheckEnabled = () => { try { return localStorage.getItem(AUTO_KEY) !== 'off' } catch { return true } }
export const setAutoCheck = (on: boolean) => { try { localStorage.setItem(AUTO_KEY, on ? 'on' : 'off') } catch { /* not remembered */ } }

export interface UpdateCheck { current: string; latest: string; tag: string; newer: boolean }
interface Progress { phase: 'idle' | 'downloading' | 'installing' | 'failed'; percent: number; error?: string }

export const RELEASES_URL = 'https://github.com/ShahzadaYT/tandemind/releases/latest'

/** `auto`: also ask by itself, at most every six hours. */
export function useAppUpdate(auto: boolean) {
  const [pressed, setPressed] = useState(false)
  const check = useQuery<UpdateCheck>({
    queryKey: ['app-update'],
    queryFn: () => apiFetch('/api/app-update'),
    enabled: auto,
    staleTime: 6 * 3600_000,
    refetchInterval: auto ? 6 * 3600_000 : false,
    retry: false,
  })
  const { data: progress } = useQuery<Progress>({
    queryKey: ['app-update-progress'],
    queryFn: () => apiFetch('/api/app-update/progress'),
    enabled: pressed,
    refetchInterval: 500,
    // The app closes while installing, so a missed answer is expected.
    retry: false,
    gcTime: 0,
  })
  const [startError, setStartError] = useState('')
  const install = () => {
    setStartError(''); setPressed(true)
    apiFetch('/api/app-update/install', { method: 'POST' })
      .catch(e => { setStartError(e instanceof Error ? e.message : String(e)); setPressed(false) })
  }
  const failedLater = pressed && progress?.phase === 'failed' ? progress.error ?? 'The update did not finish. Try again.' : ''
  const error = startError || failedLater
  const phase = !pressed || error ? 'idle' as const : progress?.phase === 'installing' ? 'installing' as const : 'downloading' as const
  return { check, phase, percent: progress?.percent ?? 0, error, install }
}
