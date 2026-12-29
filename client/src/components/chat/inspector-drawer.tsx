import { useEffect, useState, type ReactNode } from 'react'
import { X } from 'lucide-react'
import { wide } from '@/hooks/use-inspector'
import { SegmentedControl } from '@/components/ui/segmented-control'

export interface InspectorTab { id: string; label: string; content: ReactNode }

/** The right panel: beside the chat on a wide window, over it on a narrow one. */
export function InspectorDrawer({ tabs, onClose }: { tabs: InspectorTab[]; onClose: () => void }) {
  const [tab, setTab] = useState(tabs[0].id)
  useEffect(() => {
    const esc = (e: KeyboardEvent) => { if (e.key === 'Escape' && !e.defaultPrevented && !wide()) onClose() }
    window.addEventListener('keydown', esc)
    return () => window.removeEventListener('keydown', esc)
  }, [onClose])
  return (
    <aside aria-label="Settings and files" className="absolute inset-y-0 end-0 z-30 flex w-[min(360px,100%)] shrink-0 flex-col border-s bg-card shadow-2xl xl:static xl:shadow-none">
      <div className="flex shrink-0 items-center justify-between gap-2 p-3">
        {tabs.length > 1 ? <SegmentedControl value={tab} onValueChange={setTab} options={tabs.map(x => ({ value: x.id, label: x.label }))} ariaLabel="Panel" /> : <h2 className="ps-1 text-sm font-medium">{tabs[0].label}</h2>}
        <button type="button" onClick={onClose} aria-label="Close the panel" className="grid size-9 shrink-0 place-items-center rounded-lg text-muted-foreground hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"><X className="size-4" /></button>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto px-4 pb-6 pt-1">{(tabs.find(x => x.id === tab) ?? tabs[0]).content}</div>
    </aside>
  )
}
