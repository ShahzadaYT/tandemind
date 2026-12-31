import type { ReactNode } from 'react'
import { PanelRight } from 'lucide-react'
import { ModelSwitcher } from '@/components/playground/model-switcher'
import type { ChatModels } from '@/hooks/use-chat-models'
import { MenuButton } from './app-sidebar'

/** The 52px bar above Chat and Agent: who answers on the left, tools on the right. */
export function TopWorkspaceBar({ models, onRoute = models.setMode, routeNote, children, inspector, onInspector }: { models: ChatModels; onRoute?: (route: string) => void; routeNote: string; children?: ReactNode; inspector: boolean; onInspector: () => void }) {
  return (
    <header className="flex h-13 shrink-0 items-center gap-2 border-b px-2 sm:px-4">
      <MenuButton />
      <ModelSwitcher value={models.selected} options={models.options} onPick={models.pick} hubMode={models.hubMode} onHubModeChange={onRoute} routeNote={routeNote} routingStrategy={models.strategy} onRoutingStrategyChange={models.setStrategy} />
      <span className="hidden gap-1.5 sm:flex">
        {models.sees && <span className="rounded-md bg-emerald-500/12 px-1.5 py-0.5 text-xs font-medium text-emerald-800 dark:text-emerald-300" title="Can look at photos and videos">Vision</span>}
        {models.localOnly && <span className="rounded-md bg-muted px-1.5 py-0.5 text-xs font-medium text-muted-foreground" title="Only models on this PC answer">Private</span>}
      </span>
      <span className="flex-1" />
      {children}
      <button type="button" onClick={onInspector} aria-pressed={inspector} aria-label="Settings and files of this chat" title="Settings and files (Ctrl+/)"
        className="inline-flex size-9 items-center justify-center rounded-lg text-muted-foreground transition-colors hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring aria-pressed:bg-muted aria-pressed:text-foreground pointer-coarse:size-11">
        <PanelRight className="size-4.5" />
      </button>
    </header>
  )
}
