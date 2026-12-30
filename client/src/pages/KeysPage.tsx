import { useEffect, useRef, useState } from 'react'
import { useSearchParams } from 'react-router-dom'
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query'
import { apiFetch } from '@/lib/api'
import { invalidateSearchQueries } from '@/lib/search'
import { Button } from '@/components/ui/button'
import { Switch } from '@/components/ui/switch'
import { SegmentedControl } from '@/components/ui/segmented-control'
import { PageHeader } from '@/components/page-header'
import type { ApiKey, Platform } from '../../../shared/types'
import { Plus, Download } from 'lucide-react'
import { useI18n } from '@/i18n'
import { LISTED_PLATFORMS, type HealthData } from '@/components/keys/shared'
import { QuotaSignalsSection } from '@/components/keys/quota-signals-section'
import { ProxySettingsSection } from '@/components/keys/proxy-settings-section'
import { BackupsSection } from '@/components/keys/backups-section'
import { AnthropicSection } from '@/components/keys/anthropic-section'
import { ProviderList } from '@/components/keys/provider-list'
import { ProviderChecklistSection } from '@/components/keys/provider-checklist-section'
import { KeylessNotice } from '@/components/keys/keyless-notice'
import { PausedKeysBanner } from '@/components/paused-keys-banner'
import { FreeProviders } from '@/components/free-providers'
import { testSummary } from '@/lib/probe-words'
import { AddKeyDialog } from '@/components/keys/add-key-dialog'
import { ExportKeysDialog } from '@/components/keys/export-keys-dialog'
import { AgentCompatibilitySection } from '@/components/keys/agent-compatibility-section'
import { toast } from '@/lib/toast'

type KeysTab = 'providers' | 'quotaSignals' | 'apiKey' | 'anthropic' | 'agents'
const KEYS_TABS: { id: KeysTab; labelKey: string }[] = [
  { id: 'providers', labelKey: 'keys.tabProviders' },
  { id: 'quotaSignals', labelKey: 'keys.tabQuotaSignals' },
  { id: 'apiKey', labelKey: 'keys.tabApiKey' },
  { id: 'anthropic', labelKey: 'keys.tabAnthropic' },
  { id: 'agents', labelKey: 'keys.tabAgents' },
]

export default function KeysPage() {
  const { t } = useI18n()
  const queryClient = useQueryClient()
  const [tab, setTab] = useState<KeysTab>('providers')
  // `/keys?add=<platform>` opens Add key preselected to that provider, so other
  // pages can send the user straight to the one key they need (e.g. the
  // Decision routing setup guide, #1354). Unknown values are ignored.
  const [searchParams, setSearchParams] = useSearchParams()
  const linkedPlatform = LISTED_PLATFORMS.find(p => p.value === searchParams.get('add'))?.value
  const [addOpen, setAddOpen] = useState(linkedPlatform !== undefined)
  // Provider the Add key dialog opens preselected to, when the add flow was
  // entered from a checklist chip (or a link) rather than the generic Add key button.
  const [addPlatform, setAddPlatform] = useState<Platform | ''>(linkedPlatform ?? '')
  // Drop the param once read, so closing the dialog and reloading does not reopen it.
  useEffect(() => {
    if (searchParams.has('add')) setSearchParams(prev => { prev.delete('add'); return prev }, { replace: true })
  }, [searchParams, setSearchParams])
  const [exportOpen, setExportOpen] = useState(false)
  const [adding, setAdding] = useState(false)
  const addRef = useRef<HTMLDivElement>(null)
  useEffect(() => { if (adding) addRef.current?.focus() }, [adding])

  const openAddKey = (platform: Platform | '' = '') => {
    setAddPlatform(platform)
    setAddOpen(true)
  }

  // Kept at page level for the header's "Check all" gate; ProviderList runs the
  // same query (deduped by react-query) for the list itself.
  const { data: keys = [], isSuccess: keysLoaded } = useQuery<ApiKey[]>({
    queryKey: ['keys'],
    queryFn: () => apiFetch('/api/keys'),
  })

  const { data: healthData } = useQuery<HealthData>({
    queryKey: ['health'],
    queryFn: () => apiFetch('/api/health'),
    refetchInterval: 30000,
  })

  const checkAll = useMutation({
    mutationFn: () => apiFetch('/api/health/check-all', { method: 'POST' }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['health'] })
      queryClient.invalidateQueries({ queryKey: ['keys'] })
      invalidateSearchQueries(queryClient)
    },
  })

  const daily = useQuery({ queryKey: ['probe-daily'], queryFn: () => apiFetch<{ on: boolean; lastAt: number | null; localOnly: boolean }>('/api/health/probe-daily') })
  const setDaily = useMutation({
    mutationFn: (on: boolean) => apiFetch('/api/health/probe-daily', { method: 'PUT', body: JSON.stringify({ on }) }),
    onSettled: () => queryClient.invalidateQueries({ queryKey: ['probe-daily'] }),
    onError: e => toast.error((e as Error).message),
  })

  const testModels = useMutation({
    mutationFn: () => apiFetch<{ outcomes: Array<{ status: string; retired?: boolean }> }>('/api/health/probe-models', {
      method: 'POST',
      body: JSON.stringify({ all: true }),
    }),
    onSuccess: (res) => {
      const outcomes = res?.outcomes ?? []
      toast.success(testSummary(outcomes))
      queryClient.invalidateQueries({ queryKey: ['fallback'] })
      queryClient.invalidateQueries({ queryKey: ['health'] })
    },
    onError: (e) => {
      toast.error(e instanceof Error ? e.message : 'Could not test models')
    },
  })

  const showAdd = adding || (keysLoaded && keys.length === 0)

  return (
    <div>
      <PageHeader
        title={t('keys.pageTitle')}
        description={t('keys.pageDescription')}
        actions={
          <>
            {(tab === 'providers' || tab === 'quotaSignals') && keys.length > 0 && (
              <>
                <Button variant="outline" size="sm" onClick={() => checkAll.mutate()} disabled={checkAll.isPending}>
                  {checkAll.isPending ? t('keys.checking') : t('keys.checkAll')}
                </Button>
                <Button variant="outline" size="sm" onClick={() => testModels.mutate()} disabled={testModels.isPending}>
                  {testModels.isPending ? 'Testing models…' : 'Test models'}
                </Button>
              </>
            )}
            {tab === 'providers' && keys.length > 0 && (
              <Button size="sm" aria-expanded={showAdd} onClick={() => setAdding(v => !v)}>
                <Plus className="size-3.5" />
                Add provider
              </Button>
            )}
          </>
        }
      />

      <div className="mb-5">
        <SegmentedControl
          value={tab}
          onValueChange={setTab}
          options={KEYS_TABS.map(tb => ({ value: tb.id, label: t(tb.labelKey) }))}
          ariaLabel={t('keys.pageTitle')}
          className="w-full sm:w-auto"
        />
      </div>

      <div className="space-y-6">
        {tab === 'apiKey' && (
          <>
            <ProxySettingsSection />
            <BackupsSection />
          </>
        )}

        {tab === 'anthropic' && <AnthropicSection />}
        {tab === 'agents' && <AgentCompatibilitySection />}

        {tab === 'quotaSignals' && (
          <QuotaSignalsSection states={healthData?.quotaStates ?? []} />
        )}

        {tab === 'providers' && (
          <>
            <PausedKeysBanner onAddProvider={platform => openAddKey(platform ?? '')} />
            {showAdd && (
              <div ref={addRef} tabIndex={-1} className="rounded-xl border p-4 outline-none">
                <FreeProviders />
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <ProviderChecklistSection onAddKey={platform => openAddKey(platform as Platform)} />
                  <KeylessNotice />
                </div>
                <Button size="sm" variant="outline" className="mt-4" onClick={() => openAddKey()}>{t('keys.addKey')} for another provider</Button>
              </div>
            )}
            <ProviderList onAddKey={platform => openAddKey(platform ?? '')} />
            {keys.length > 0 && (
              <div className="flex flex-wrap items-center justify-between gap-3 border-t pt-4">
                {daily.data && (
                  <label className="flex items-center gap-2 text-sm" title="Once a day, soon after Tandemind starts. Models that do not answer are tried last until they answer again.">
                    <Switch checked={daily.data.on} onCheckedChange={on => setDaily.mutate(on)} disabled={setDaily.isPending} />
                    Test every morning
                    {daily.data.on && <span className="text-xs text-muted-foreground">{daily.data.localOnly ? 'Paused: Local only is on' : daily.data.lastAt ? `Last: ${new Date(daily.data.lastAt).toLocaleString([], { weekday: 'short', hour: '2-digit', minute: '2-digit' })}` : 'Starts in a minute'}</span>}
                  </label>
                )}
                <Button variant="outline" size="sm" onClick={() => setExportOpen(true)}>
                <Download className="size-3.5" />
                {t('keys.export')}
                </Button>
              </div>
            )}
          </>
        )}
      </div>

      <AddKeyDialog open={addOpen} onOpenChange={setAddOpen} initialPlatform={addPlatform || undefined} />
      {/* Mounted only while open so the export flow always starts at step one
          and never retains a previously typed password. */}
      {exportOpen && <ExportKeysDialog open={exportOpen} onOpenChange={setExportOpen} />}
    </div>
  )
}
