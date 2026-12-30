import type { ProbeStatus } from '@/lib/probe-words'
import { useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { apiFetch } from '@/lib/api'
import { buildModelOptions } from '@/lib/model-groups'
import { readHubMode, writeHubMode } from '@/lib/hub-modes'
import {
  readReasoningPrefs, reasoningControlFor, resolveReasoning, setReasoningChoice, writeReasoningPrefs,
  type ReasoningChoice, type ReasoningControl, type ReasoningPrefs,
} from '@/lib/playground-reasoning'
import { toast } from '@/lib/toast'
import type { Chain } from '@/components/chain-manager'
import { useI18n } from '@/i18n'
import { modelTitle } from '@/lib/model-title'

interface FallbackEntry {
  modelDbId: number
  priority: number
  enabled: boolean
  platform: string
  modelId: string
  canonicalId?: string
  displayName: string
  sizeLabel: string
  intelligenceRank: number
  supportsVision: boolean
  /** Reasoning knobs this row is known to honor; absent when none (#2028). */
  reasoning?: ReasoningControl
  keyCount: number
  probeStatus?: ProbeStatus
  probeLatencyMs?: number | null
  isNew?: boolean
}

export interface EngineInfo {
  models: { id: string; name: string; sizeMiB: number; mmproj?: string }[]
  state: { status: 'idle' | 'loading' | 'ready' | 'error'; model?: { id: string; name: string; hasVision?: boolean }; context?: number; vramMiB?: number; error?: string; startedAt?: number; expectedMs?: number; card?: CardHolder; speed?: { last?: number; usual?: number } }
}
/** Another program that has the graphics card. `asked`: it borrowed the card itself. */
export interface CardHolder { by: string; since: number; usualSec?: number; asked?: boolean; waiting: number }

/** The engine on this PC. Every caller shares one request (key `engine-chip`). */
export function useEngine() {
  return useQuery<EngineInfo>({
    queryKey: ['engine-chip'],
    queryFn: () => apiFetch('/api/engine'),
    refetchInterval: q => (q.state.data?.state?.status === 'loading' ? 1000 : 3000),
  }).data
}

/** Which model answers, and everything the pickers of Chat and Agent need to offer one. */
export function useChatModels() {
  const { t } = useI18n()
  const queryClient = useQueryClient()
  const engine = useEngine()
  const [selected, setSelected] = useState(() => localStorage.getItem('playground.model') ?? 'auto')
  const [hubMode, setHubMode] = useState(readHubMode)
  const [reasoningPrefs, setReasoningPrefs] = useState<ReasoningPrefs>(readReasoningPrefs)

  const pick = (v: string) => { setSelected(v); localStorage.setItem('playground.model', v) }
  const updateHubMode = (id: string) => { setHubMode(id); writeHubMode(id) }
  /** The routing of Auto is one setting for the whole app, so it is saved on the server too. */
  const setMode = (id: string) => {
    updateHubMode(id)
    if (selected !== 'auto') pick('auto')
    const pref = id === 'private' ? 'local-only' : id === 'cloud' ? 'cloud-first' : 'local-first'
    const mode = id === 'private' || id === 'cloud' || id === 'draft-review' ? id : ''
    void Promise.all([
      apiFetch('/api/local/route-pref', { method: 'PUT', body: JSON.stringify({ pref }) }),
      apiFetch('/api/local/default-mode', { method: 'PUT', body: JSON.stringify({ mode }) }),
    ])
      .then(() => Promise.all([queryClient.invalidateQueries({ queryKey: ['local-status'] }), queryClient.invalidateQueries({ queryKey: ['voice-status'] })]))
      .catch(() => { /* offline or a unit test */ })
  }

  const { data: entries = [] } = useQuery<FallbackEntry[]>({ queryKey: ['fallback'], queryFn: () => apiFetch('/api/fallback') })
  const { data: routing } = useQuery<{ strategy?: string }>({ queryKey: ['fallback-routing'], queryFn: () => apiFetch('/api/fallback/routing') })
  const setStrategy = (strategy: 'smartest' | 'fastest' | 'reliable') => {
    void apiFetch('/api/fallback/routing', { method: 'PUT', body: JSON.stringify({ strategy }) })
      .then(() => queryClient.invalidateQueries({ queryKey: ['fallback-routing'] }))
      .catch(() => toast.error('Could not update work style'))
  }
  // Every custom chain is served as an `auto:<name>` model (#1021); the id is made the way routes/proxy.ts makes it.
  const { data: chains = [] } = useQuery<Chain[]>({ queryKey: ['profiles'], queryFn: () => apiFetch('/api/profiles') })
  const { data: status } = useQuery<{ routePref?: string }>({ queryKey: ['local-status'], queryFn: () => apiFetch('/api/local/status') })
  const disk = engine?.models ?? []

  const available = entries.filter(e => e.keyCount > 0 && e.enabled)
  const grouped = buildModelOptions(available, true)
  const chainOptions = chains.filter(c => c.type === 'custom').map(c => ({
    value: `auto:${c.name.toLowerCase()}`, label: c.emoji ? `${c.emoji} ${c.name}` : c.name, sub: `auto:${c.name.toLowerCase()}`,
  }))
  const options = [
    { value: 'auto', label: t('playground.autoModel'), sub: '' },
    // Upstream's multi-model "Fusion" is only shown to a chat already using it.
    ...(selected === 'fusion' ? [{ value: 'fusion', label: t('playground.fusionModel'), sub: '' }] : []),
    ...chainOptions,
    ...disk
      .filter(m => !grouped.some(o => o.value.replace(/^local\//, '').toLowerCase() === m.id.toLowerCase()))
      .map(m => ({ value: `local/${m.id}`, label: disk.some(o => o !== m && modelTitle(o.name) === modelTitle(m.name)) ? m.name : modelTitle(m.name), sub: `On this PC · ${(m.sizeMiB / 1024).toFixed(1)} GB` })),
    // Size tier first, then the catalog's rank inside the tier (#135).
    ...grouped.slice()
      .sort((a, b) => a.sizeTier - b.sizeTier || a.intelligenceRank - b.intelligenceRank || a.label.localeCompare(b.label, undefined, { sensitivity: 'base' }))
      .map(o => ({
        value: o.value, label: o.label, sub: o.providerCount > 1 ? t('models.providerCount', { count: o.providerCount }) : o.platform,
        isNew: Boolean(o.isNew), probeStatus: o.probeStatus ?? null, probeLatencyMs: o.probeLatencyMs ?? null,
      })),
  ]

  const localId = selected.replace(/^local\//, '')
  const picked = disk.find(m => m.id === localId)
  const isLocal = !!picked || selected.startsWith('local/')
  const byServer = selected === 'auto' || selected === 'fusion' || selected.startsWith('auto:')
  const running = engine?.state?.status === 'ready' || engine?.state?.status === 'loading' ? engine.state.model : undefined
  const sees = picked ? !!picked.mmproj
    : available.some(e => e.supportsVision && (e.canonicalId ?? e.modelId) === selected)
  const localOnly = hubMode === 'private' || status?.routePref === 'local-only'

  const reasoningControl = reasoningControlFor(selected, available)
  const reasoningChoice = resolveReasoning(reasoningPrefs, selected, reasoningControl)

  return {
    selected, pick, options, hubMode, updateHubMode, setMode, strategy: routing?.strategy, setStrategy, engine, localOnly,
    label: options.find(o => o.value === selected)?.label ?? selected,
    /** Files are read at full size for a model on this PC, smaller for the cloud. */
    target: (isLocal || (byServer && hubMode !== 'cloud') ? 'local' : 'cloud') as 'local' | 'cloud',
    /** Known not to see pictures. Where the server picks the model, it picks one that can. */
    blind: !byServer && !sees,
    sees: byServer ? !!running?.hasVision : sees,
    /** How much the model can read at once, when that is known. */
    context: isLocal || (byServer && hubMode !== 'cloud') ? engine?.state?.context : undefined,
    reasoning: reasoningControl && reasoningChoice ? { control: reasoningControl, choice: reasoningChoice } : null,
    reasoningChoice,
    setReasoning: (next: ReasoningChoice) => {
      const prefs = setReasoningChoice(reasoningPrefs, selected, next)
      setReasoningPrefs(prefs)
      writeReasoningPrefs(prefs)
    },
  }
}
export type ChatModels = ReturnType<typeof useChatModels>
