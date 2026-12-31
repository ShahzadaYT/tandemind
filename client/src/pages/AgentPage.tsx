import { useState, type KeyboardEvent } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { InspectorDrawer } from '@/components/chat/inspector-drawer'
import { useInspector } from '@/hooks/use-inspector'
import { AgentSettings } from '@/components/chat/settings-panel'
import { AgentWorkspace } from '@/components/playground/agent-workspace'
import { LocalModelSettings } from '@/components/playground/local-model-settings'
import { TopWorkspaceBar } from '@/components/shell/top-workspace-bar'
import { WaitingBadge } from '@/components/waiting-badge'
import { SchedulesTab } from '@/components/schedules-tab'
import { ProjectsTab } from '@/components/projects-tab'
import { MemoryPanel } from '@/components/memory-panel'
import { SkillsPanel } from '@/components/skills-panel'
import { ExtensionsPanel } from '@/components/extensions-panel'
import { RecipesTab } from '@/components/playground/recipes-tab'
import { useChatModels } from '@/hooks/use-chat-models'
import { readAgentSettings, writeAgentSettings, type AgentRunSettings } from '@/lib/agent'
import { useChatCommands } from '@/lib/chat-commands'

const TABS = [['chat', 'Agent'], ['projects', 'Projects'], ['recipes', 'Recipes'], ['scheduled', 'Scheduled'], ['memory', 'Memory'], ['skills', 'Skills'], ['extensions', 'Extensions']] as const
type Tab = (typeof TABS)[number][0]

export default function AgentPage() {
  const qc = useQueryClient()
  const models = useChatModels('agent')
  const inspector = useInspector('playground.agentSettingsOpen')
  const [settings, setSettingsState] = useState<AgentRunSettings>(readAgentSettings)
  const setSettings = (v: AgentRunSettings) => { setSettingsState(v); writeAgentSettings(v) }
  const [tab, setTab] = useState<Tab>(() => {
    const asked = new URLSearchParams(window.location.search).get('tab')
    return TABS.find(([id]) => id === asked)?.[0] ?? 'chat'
  })
  const saved = () => { void qc.invalidateQueries({ queryKey: ['playground-conversations'] }) }
  useChatCommands(c => { if (c.do === 'inspector') inspector.toggle(); if (c.do === 'agent') setTab('chat') })

  const onKeys = (e: KeyboardEvent) => {
    const at = TABS.findIndex(([id]) => id === tab)
    const to = { ArrowLeft: Math.max(0, at - 1), ArrowRight: Math.min(TABS.length - 1, at + 1), Home: 0, End: TABS.length - 1 }[e.key]
    if (to === undefined) return
    e.preventDefault()
    setTab(TABS[to][0])
    document.getElementById(`agent-tab-${TABS[to][0]}`)?.focus()
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
      <TopWorkspaceBar models={models} routeNote="for the jobs you start here" inspector={inspector.open} onInspector={inspector.toggle} />
      <div role="tablist" aria-label="Agent sections" onKeyDown={onKeys} className="flex shrink-0 gap-1 overflow-x-auto [scrollbar-width:none] border-b px-3 sm:px-4">
        {TABS.map(([id, label]) => (
          <button key={id} type="button" role="tab" id={`agent-tab-${id}`} aria-selected={tab === id} aria-controls="agent-tabpanel" tabIndex={tab === id ? 0 : -1} onClick={() => setTab(id)}
            className="-mb-px inline-flex h-10 shrink-0 items-center gap-1.5 border-b-2 border-transparent px-2.5 text-[13px] text-muted-foreground transition-colors hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring aria-selected:border-primary aria-selected:font-medium aria-selected:text-foreground">
            {label}{id === 'scheduled' && <WaitingBadge of="scheduled" />}
          </button>
        ))}
      </div>
      <div className="relative flex min-h-0 flex-1 overflow-hidden">
        <div id="agent-tabpanel" role="tabpanel" aria-labelledby={`agent-tab-${tab}`} className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
          {tab === 'chat' ? (
            <AgentWorkspace model={models.selected} mode={models.selected === 'auto' ? models.agentMode : 'off'} onSaved={saved} runSettings={settings} onRunSettingsChange={setSettings} />
          ) : tab === 'recipes' ? <RecipesTab onSaved={saved} /> : (
            <div className="min-h-0 flex-1 overflow-y-auto p-4 sm:p-6">
              <div className="mx-auto w-full max-w-3xl">
                {tab === 'projects' ? <ProjectsTab onOpen={() => setTab('chat')} /> : tab === 'scheduled' ? <SchedulesTab onMakeRecipe={() => setTab('recipes')} /> : tab === 'memory' ? <MemoryPanel /> : tab === 'skills' ? <SkillsPanel /> : <ExtensionsPanel />}
              </div>
            </div>
          )}
        </div>
        {inspector.open && <InspectorDrawer onClose={inspector.close} tabs={[{ id: 'settings', label: 'Agent settings', content: <div className="space-y-6"><LocalModelSettings model={models.selected} purpose="agent" /><AgentSettings value={settings} onChange={setSettings} /></div> }]} />}
      </div>
    </div>
  )
}
