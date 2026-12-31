import { useEffect, useRef, useState, type CSSProperties } from 'react'
import { Dialog as DialogPrimitive } from '@base-ui/react/dialog'
import { useQuery } from '@tanstack/react-query'
import { Link, useLocation } from 'react-router-dom'
import {
  Bot, Cpu, History, KeyRound, LogOut, Menu, MessageSquare, Moon, MoreHorizontal, PanelLeftClose, PanelLeftOpen, Pencil, Plug, Plus, ScrollText, Search, Settings, Smartphone, Sun, Trash2, Users,
} from 'lucide-react'
import { FileIcon } from '@/components/attachments/file-icon'
import { ChangeCredentialsModal, type AuthStatus } from '@/components/auth-gate'
import { SideHandle } from '@/components/side-handle'
import { useSideWidth } from '@/hooks/use-side-width'
import { openCommandPalette } from '@/components/command-palette-state'
import { canUsePhone, PhoneDialog } from '@/components/phone-access'
import { SettingsDialog } from '@/components/settings-dialog'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import { WaitingBadge } from '@/components/waiting-badge'
import { useConversations } from '@/hooks/use-conversations'
import { useI18n } from '@/i18n'
import { apiFetch, logout } from '@/lib/api'
import { MENU_EVENT, openMenu } from '@/lib/chat-commands'
import { isDesktopApp, isMac, isMacDesktop } from '@/lib/desktop'
import { groupByDay, type ConversationSummary } from '@/lib/playground-conversations'
import { useTheme } from '@/theme-context'
import { EngineChip } from './engine-chip'

const NAV = [
  { to: '/', icon: MessageSquare, label: 'Chat', on: (p: string) => p === '/' || p === '/chats' },
  { to: '/agent', icon: Bot, label: 'Agent', on: (p: string) => p === '/agent' },
  { to: '/bots', icon: Users, label: 'Bots', on: (p: string) => p === '/bots' },
  { to: '/models/local', icon: Cpu, label: 'Models', on: (p: string) => p.startsWith('/models') },
  { to: '/connect', icon: Plug, label: 'Connect apps', on: (p: string) => p === '/connect' },
  { to: '/activity/requests', icon: ScrollText, label: 'Activity', on: (p: string) => p.startsWith('/activity') },
]
const KEY = isMac ? '⌘' : 'Ctrl '
const OPEN_KEY = 'shell.sidebar'
const SHOWN = 60
const NO_DRAG = isDesktopApp ? ({ WebkitAppRegion: 'no-drag' } as CSSProperties) : undefined
const ICON = 'inline-flex size-9 shrink-0 items-center justify-center rounded-lg text-muted-foreground transition-colors hover:bg-sidebar-accent hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring'

function ChatRow({ chat, active, onOpen, onRename, onDelete }: { chat: ConversationSummary; active: boolean; onOpen: () => void; onRename: (title: string) => void; onDelete: () => void }) {
  const { t } = useI18n()
  const [draft, setDraft] = useState<string | null>(null)
  const [armed, setArmed] = useState(false)
  const box = useRef<HTMLInputElement>(null)
  const naming = draft !== null
  useEffect(() => { if (naming) box.current?.select() }, [naming])
  const title = chat.title || t('playgroundSessions.untitled')
  const save = () => { const next = draft?.trim(); setDraft(null); if (next && next !== chat.title) onRename(next) }
  if (naming) {
    return <input ref={box} value={draft} aria-label={t('playgroundSessions.renamePlaceholder')} onChange={e => setDraft(e.target.value)} onBlur={save}
      onKeyDown={e => { if (e.key === 'Enter') save(); if (e.key === 'Escape') { e.stopPropagation(); setDraft(null) } }}
      className="h-8 w-full rounded-lg border border-input bg-background px-2 text-[13px] outline-none focus-visible:ring-2 focus-visible:ring-ring" />
  }
  return (
    <div className={`group flex h-8 items-center rounded-lg transition-colors pointer-coarse:h-11 ${active ? 'bg-sidebar-accent' : 'hover:bg-sidebar-accent/60'}`}>
      <button type="button" onClick={onOpen} aria-current={active || undefined} title={title} className="flex h-full min-w-0 flex-1 items-center gap-1.5 rounded-lg ps-2.5 text-start focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
        <span className={`truncate text-[13px] ${active ? 'font-medium' : 'text-foreground/85'}`}>{title}</span>
        {chat.kinds?.slice(0, 3).map(k => <FileIcon key={k} kind={k} className="size-3 shrink-0 text-muted-foreground" />)}
      </button>
      <DropdownMenu onOpenChange={open => { if (!open) setArmed(false) }}>
        <DropdownMenuTrigger aria-label={`${t('playgroundSessions.actions')}: ${title}`} className="grid size-7 shrink-0 place-items-center rounded-md text-muted-foreground opacity-0 hover:text-foreground focus-visible:opacity-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring group-hover:opacity-100 data-popup-open:opacity-100 pointer-coarse:opacity-100"><MoreHorizontal className="size-4" /></DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="w-40">
          <DropdownMenuItem onClick={() => setDraft(chat.title)}><Pencil />{t('playgroundSessions.rename')}</DropdownMenuItem>
          <DropdownMenuItem variant="destructive" closeOnClick={armed} onClick={() => { if (armed) onDelete(); else setArmed(true) }}><Trash2 />{armed ? t('common.confirm') : t('common.delete')}</DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
    </div>
  )
}

function AccountMenu() {
  const { t } = useI18n()
  const [mode, setMode] = useState<'password' | 'email' | null>(null)
  const { data } = useQuery<AuthStatus>({ queryKey: ['auth-status'], queryFn: () => apiFetch('/api/auth/status') })
  return (
    <>
      <DropdownMenu>
        <DropdownMenuTrigger className={ICON} aria-label="Account"><MoreHorizontal className="size-4.5" /></DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="w-48">
          {data?.hasLocalPassword !== false && <>
            <DropdownMenuItem onClick={() => setMode('email')}><span className="flex size-4 items-center justify-center text-xs font-bold">@</span>{t('auth.changeEmail')}</DropdownMenuItem>
            <DropdownMenuItem onClick={() => setMode('password')}><KeyRound />{t('auth.changePassword')}</DropdownMenuItem>
            <DropdownMenuSeparator />
          </>}
          <DropdownMenuItem onClick={() => logout()}><LogOut />{t('nav.signOut')}</DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
      {mode && <ChangeCredentialsModal mode={mode} onClose={() => setMode(null)} />}
    </>
  )
}

function Panel({ open, toggle, onGo, onSettings }: { open: boolean; toggle?: () => void; onGo?: () => void; onSettings: () => void }) {
  const { t } = useI18n()
  const { pathname } = useLocation()
  const { conversations, activeId, open: openChat, rename, remove } = useConversations()
  const { resolvedDark, setTheme } = useTheme()
  const [phone, setPhone] = useState(false)
  const row = (active: boolean) => `flex h-8 items-center gap-2.5 rounded-lg text-[13px] transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring pointer-coarse:h-11 ${open ? 'px-2.5' : 'justify-center'} ${active ? 'bg-sidebar-accent font-medium text-foreground' : 'text-muted-foreground hover:bg-sidebar-accent/60 hover:text-foreground'}`
  const themeLabel = resolvedDark ? 'Use the light theme' : 'Use the dark theme'
  return (
    <>
      <div className={`flex h-13 shrink-0 items-center ${open ? 'justify-between ps-4 pe-2' : 'justify-center'}`}>
        {open && <Link to="/" onClick={onGo} style={NO_DRAG} className="flex min-w-0 items-center gap-2.5 rounded-md focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
          <img src={`${import.meta.env.BASE_URL}favicon.svg`} alt="" className="size-7 rounded-lg" /><span className="truncate text-[15px] font-semibold tracking-tight">Tandemind</span>
        </Link>}
        {toggle && <button type="button" onClick={toggle} style={NO_DRAG} className={ICON} aria-expanded={open} aria-label={open ? 'Make the sidebar small' : 'Open the sidebar'} title={open ? 'Make the sidebar small' : 'Open the sidebar'}>{open ? <PanelLeftClose className="size-4.5" /> : <PanelLeftOpen className="size-4.5" />}</button>}
      </div>
      <div className="shrink-0 space-y-1.5 px-2 pb-2" style={NO_DRAG}>
        <button type="button" onClick={() => { openChat(null); onGo?.() }} aria-label={open ? undefined : 'New chat'} title={`New chat (${KEY}N)`}
          className={`flex h-10 w-full items-center gap-2 rounded-xl bg-primary text-[13px] font-semibold text-primary-foreground transition-opacity hover:opacity-90 focus-visible:outline-none focus-visible:ring-3 focus-visible:ring-ring/50 ${open ? 'px-3' : 'justify-center'}`}>
          <Plus className="size-4.5 shrink-0" aria-hidden />{open && <><span className="flex-1 text-start">New chat</span><kbd className="font-sans text-xs font-medium opacity-75">{KEY}N</kbd></>}
        </button>
        <button type="button" onClick={() => { openCommandPalette(); onGo?.() }} aria-label={open ? undefined : 'Search'} title={`Search (${KEY}K)`} className={`${row(false)} w-full`}>
          <Search className="size-4 shrink-0" aria-hidden />{open && <><span className="flex-1 text-start">Search</span><kbd className="font-sans text-xs">{KEY}K</kbd></>}
        </button>
      </div>
      <nav aria-label="Main" className="shrink-0 px-2 pb-2" style={NO_DRAG}>
        <ul className="space-y-0.5">
          {NAV.map(n => {
            const active = n.on(pathname)
            return (
              <li key={n.to}><Link to={n.to} onClick={onGo} aria-current={active ? 'page' : undefined} aria-label={open ? undefined : n.label} title={open ? undefined : n.label} className={row(active)}>
                <n.icon className={`size-4 shrink-0 ${active ? 'text-primary' : ''}`} aria-hidden />{open && <>{n.label}{n.to === '/agent' && <WaitingBadge of="agent" />}{n.to === '/bots' && <WaitingBadge of="teams" />}</>}
              </Link></li>
            )
          })}
        </ul>
      </nav>
      {open ? (
        <div className="min-h-0 flex-1 overflow-y-auto border-t border-sidebar-border px-2 py-2" style={NO_DRAG}>
          {conversations.length === 0 && <p className="px-2.5 py-2 text-xs text-muted-foreground">{t('playgroundSessions.empty')}</p>}
          {groupByDay(conversations.slice(0, SHOWN)).map(g => (
            <section key={g.label} aria-label={g.label} className="pb-2">
              <h2 className="px-2.5 pb-1 pt-1.5 text-xs font-medium text-muted-foreground">{g.label}</h2>
              <ul className="space-y-0.5">{g.rows.map(c => <li key={c.id}><ChatRow chat={c} active={c.id === activeId} onOpen={() => { openChat(c.id); onGo?.() }} onRename={title => rename(c.id, title)} onDelete={() => remove(c.id)} /></li>)}</ul>
            </section>
          ))}
          {conversations.length > 0 && <Link to="/chats" onClick={onGo} className={row(pathname === '/chats')}><History className="size-4" aria-hidden />All chats</Link>}
        </div>
      ) : <div className="flex-1" />}
      <div className="shrink-0 space-y-1.5 border-t border-sidebar-border p-2" style={NO_DRAG}>
        {canUsePhone() && <button type="button" onClick={() => setPhone(true)} aria-label={open ? undefined : 'Use on your phone'} title={open ? undefined : 'Use on your phone'} className={`${row(false)} w-full`}>
          <Smartphone className="size-4 shrink-0" aria-hidden />{open && 'Use on your phone'}
        </button>}
        <PhoneDialog open={phone} onOpenChange={setPhone} />
        <EngineChip compact={!open} />
        <div className={`flex items-center ${open ? 'gap-0.5' : 'flex-col'}`}>
          <button type="button" onClick={() => { onGo?.(); onSettings() }} aria-label={t('nav.settings')} title={t('nav.settings')} className={ICON}><Settings className="size-4.5" /></button>
          <button type="button" onClick={() => setTheme(resolvedDark ? 'light' : 'dark')} aria-label={themeLabel} title={themeLabel} className={ICON}>{resolvedDark ? <Sun className="size-4.5" /> : <Moon className="size-4.5" />}</button>
          {/* The desktop app signs in with a hidden account: nothing to change or sign out of. */}
          {!isDesktopApp && <AccountMenu />}
        </div>
      </div>
    </>
  )
}

/** The sidebar: a column on a wide window, a drawer on a narrow one. */
export function AppSidebar() {
  const [open, setOpen] = useState(() => localStorage.getItem(OPEN_KEY) !== '0')
  const [drawer, setDrawer] = useState(false)
  const side = useSideWidth('sidebar.width', 260)
  const [settings, setSettings] = useState(false)
  useEffect(() => {
    const show = () => setDrawer(true)
    window.addEventListener(MENU_EVENT, show)
    return () => window.removeEventListener(MENU_EVENT, show)
  }, [])
  const toggle = () => { localStorage.setItem(OPEN_KEY, open ? '0' : '1'); setOpen(!open) }
  return (
    <>
      <aside aria-label="Sidebar" style={{ ...(open ? side.style : {}), ...(isDesktopApp ? { WebkitAppRegion: 'drag' } : {}) } as CSSProperties}
        className={`sticky top-0 z-40 hidden h-dvh shrink-0 flex-col overflow-hidden border-e border-sidebar-border bg-sidebar md:flex ${open ? '' : 'w-14'} ${isMacDesktop ? 'pt-9' : ''}`}>
        <Panel open={open} toggle={toggle} onSettings={() => setSettings(true)} />
      </aside>
      {open && <SideHandle label="Resize the sidebar" side={side} />}
      <DialogPrimitive.Root open={drawer} onOpenChange={setDrawer}>
        <DialogPrimitive.Portal>
          <DialogPrimitive.Backdrop className="fixed inset-0 z-50 bg-black/50 md:hidden" />
          <DialogPrimitive.Popup aria-label="Menu" className="fixed inset-y-0 start-0 z-50 flex w-[min(300px,86vw)] flex-col border-e border-sidebar-border bg-sidebar shadow-xl outline-none transition-transform duration-200 ease-out data-ending-style:-translate-x-full data-starting-style:-translate-x-full motion-reduce:transition-none md:hidden">
            <Panel open onGo={() => setDrawer(false)} onSettings={() => setSettings(true)} />
          </DialogPrimitive.Popup>
        </DialogPrimitive.Portal>
      </DialogPrimitive.Root>
      <SettingsDialog open={settings} onOpenChange={setSettings} />
    </>
  )
}

export function MenuButton() {
  return <button type="button" onClick={openMenu} aria-label="Open the menu" className={`${ICON} size-10 md:hidden`} style={NO_DRAG}><Menu className="size-5" /></button>
}
