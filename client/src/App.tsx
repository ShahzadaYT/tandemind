import { Suspense, lazy, useEffect, useRef, type ReactNode } from 'react'
import { UpdateBanner } from '@/components/update-banner'
import { LoadingModel } from '@/components/loading-model'
import { BrowserRouter, Routes, Route, Navigate, useLocation } from 'react-router-dom'
import { MutationCache, QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { AuthGate } from '@/components/auth-gate'
import { CommandPalette } from '@/components/command-palette'
import { ErrorBoundary } from '@/components/error-boundary'
import { AppSidebar, MenuButton } from '@/components/shell/app-sidebar'
import { Toaster } from '@/components/toaster'
import { ModelsTabs, ActivityTabs } from '@/components/section-tabs'
import { NewBuildPrompt } from '@/components/new-build-prompt'
import { I18nProvider, useI18n } from '@/i18n'
import { useConversations } from '@/hooks/use-conversations'
import { chatCommand } from '@/lib/chat-commands'
import { isDesktopApp, isMacDesktop } from '@/lib/desktop'
import { toast } from '@/lib/toast'
import { ThemeProvider } from '@/theme'

// Route pages are code-split: each loads on first navigation instead of
// shipping in the entry chunk. Shell, navbar and auth gate stay eager.
const KeysPage = lazy(() => import('@/pages/KeysPage'))
const ChatPage = lazy(() => import('@/pages/ChatPage'))
const AgentPage = lazy(() => import('@/pages/AgentPage'))
const BotsPage = lazy(() => import('@/pages/BotsPage'))
const ChatsPage = lazy(() => import('@/pages/ChatsPage'))
const FallbackPage = lazy(() => import('@/pages/FallbackPage'))
const ModelDetailPage = lazy(() => import('@/pages/ModelDetailPage'))
const AnalyticsPage = lazy(() => import('@/pages/AnalyticsPage'))
const LogsPage = lazy(() => import('@/pages/LogsPage'))
const NotFoundPage = lazy(() => import('@/pages/NotFoundPage'))
const LocalModels = lazy(() => import('@/pages/LocalPage'))
const HomePage = lazy(() => import('@/pages/HomePage'))
const ConnectPage = lazy(() => import('@/pages/ConnectPage'))

// Every failed mutation surfaces as an error toast, so no action fails
// silently. A page that already shows the failure inline can opt out with
// `meta: { silenceToast: true }` on the mutation.
const queryClient = new QueryClient({
  // staleTime dedupes the mount storm (#1047) and keeps page-to-page
  // navigation off the network: the Models page alone mounts ~13 queries,
  // several of them the same endpoint from different components, and
  // staleTime 0 refetched every one of them on every navigation and window
  // focus. Cached data renders immediately either way; this only decides
  // whether a background refetch follows. Thirty seconds is shorter than any
  // poller here (refetchInterval still fires on its own clock), and mutations
  // invalidate explicitly, so nothing user-visible goes stale.
  defaultOptions: { queries: { staleTime: 30_000 } },
  mutationCache: new MutationCache({
    onError: (error, _variables, _context, mutation) => {
      if (mutation.meta?.silenceToast) return
      toast.error(error instanceof Error ? error.message : String(error))
    },
  }),
})

// The preload's own classList.add can run before this document exists, so the page
// claims the class itself before the first paint (html.desktop styles need it).
if (isDesktopApp) document.documentElement.classList.add('desktop', ...(isMacDesktop ? ['desktop-mac'] : []))

// Neutral placeholder while a lazily loaded route chunk arrives.
function RouteFallback() {
  const { t } = useI18n()
  return <div className="min-h-[40vh]" role="status" aria-busy="true" aria-label={t('common.loading')} />
}

// Keyed by pathname so navigating away from a crashed page resets the boundary.
function PageBoundary({ children }: { children: ReactNode }) {
  const location = useLocation()
  return <ErrorBoundary key={location.pathname}>{children}</ErrorBoundary>
}

// Routes that own the whole viewport instead of sitting in the shell's centred,
// padded column: Chat, Agent and All chats scroll inside their own panes, so the
// page must be exactly as tall as the window.
const FULL_BLEED_ROUTES = new Set(['/', '/agent', '/chats', '/bots'])

// The shell's content container. A full-bleed route drops the max-width and the
// padding and becomes a flex child that fills the rest of the screen; every
// other route gets a centred column that is always exactly max-w-6xl wide.
//
// `w-full` is load-bearing, not decoration. This <main> is an item of a COLUMN
// flex container, so its cross axis is the horizontal one — and flexbox only
// stretches an item across the cross axis when neither cross-axis margin is
// auto (CSS Flexbox §9.6). `mx-auto` sets both, so without an explicit width
// the column shrink-to-fits its content instead: the page is only ever as wide
// as the widest thing that has finished rendering. On a page that fills in from
// several independent queries — Analytics fires ten — that turns every arriving
// response into a visible horizontal jump as the column re-fits, and pages
// whose content never reaches 72rem (Analytics, Premium) settle narrower than
// they were designed to be. A definite width makes the column 72rem from the
// first paint, and `mx-auto` goes back to only centring it.
function PageContainer({ children }: { children: ReactNode }) {
  const location = useLocation()
  const fullBleed = FULL_BLEED_ROUTES.has(location.pathname)
  return (
    <main className={`min-w-0 ${fullBleed ? 'flex min-h-0 flex-1 flex-col' : 'mx-auto w-full max-w-5xl px-4 py-6 sm:px-8'}`}>
      {children}
    </main>
  )
}

// The shell column. Padded routes keep `min-h-screen` and scroll as a document;
// a full-bleed route pins the shell to the dynamic viewport instead, because
// min-height alone is a floor, not a ceiling: with an indefinite shell height
// every flex-1 container below grows with its content and the document scrolls
// rather than the one pane (the Playground transcript) that means to.
/** Old links such as /keys?add=groq keep their query when they move. */
function KeepSearch({ to }: { to: string }) {
  const { search } = useLocation()
  return <Navigate to={`${to}${search}`} replace />
}

/** A narrow window has no sidebar column: pages without their own top bar get the menu button here. */
function NarrowHeader() {
  const { pathname } = useLocation()
  if (pathname === '/' || pathname === '/agent') return null
  return <header className="sticky top-0 z-30 flex h-13 shrink-0 items-center gap-1 border-b bg-background px-2 md:hidden"><MenuButton /><span className="text-sm font-semibold">Tandemind</span></header>
}

/** Keys that work everywhere: Ctrl+N new chat, and for the open chat Ctrl+Shift+V, Ctrl+Shift+M and Ctrl+/. */
function Shortcuts() {
  const { open } = useConversations()
  const latest = useRef(open)
  useEffect(() => { latest.current = open })
  useEffect(() => {
    const on = (e: KeyboardEvent) => {
      if (!(e.ctrlKey || e.metaKey) || e.altKey || document.querySelector('[role="dialog"]')) return
      const key = `${e.shiftKey ? 'shift+' : ''}${e.key.toLowerCase()}`
      const act = { n: () => latest.current(null), 'shift+v': () => chatCommand({ do: 'voice-search' }), 'shift+m': () => chatCommand({ do: 'dictate' }), '/': () => chatCommand({ do: 'inspector' }) }[key]
      if (!act) return
      e.preventDefault()
      act()
    }
    window.addEventListener('keydown', on)
    return () => window.removeEventListener('keydown', on)
  }, [])
  return null
}

function AppShell({ children }: { children: ReactNode }) {
  const location = useLocation()
  const fullBleed = FULL_BLEED_ROUTES.has(location.pathname)
  return (
    <div className={`flex flex-col md:flex-row ${fullBleed ? 'h-dvh overflow-hidden' : 'min-h-screen'} ${isMacDesktop ? 'desktop-backdrop' : 'bg-background'}`}>
      {children}
    </div>
  )
}

function App() {
  return (
    <QueryClientProvider client={queryClient}>
      <ThemeProvider>
        <I18nProvider>
          <BrowserRouter basename={import.meta.env.BASE_URL}>
            <AuthGate>
              {/* Column, so a full-bleed route can claim the height the navbar
                  leaves without anyone having to know how tall the navbar is.
                  Fixed-position children (toaster, palette, reminder) are out of
                  flow, and a padded route stretches to nothing it can show. */}
              <AppShell>
                <AppSidebar />
                <Shortcuts />
                <NarrowHeader />
                <LoadingModel />
                <UpdateBanner />
                <PageContainer>
                  <PageBoundary>
                    <Suspense fallback={<RouteFallback />}>
                    <Routes>
                      <Route path="/" element={<ChatPage />} />
                      <Route path="/chats" element={<ChatsPage />} />
                      <Route path="/models/overview" element={<><ModelsTabs /><HomePage /></>} />
                      <Route path="/models" element={<Navigate to="/models/local" replace />} />
                      <Route path="/models/local" element={<><ModelsTabs /><LocalModels /></>} />
                      <Route path="/models/cloud" element={<><ModelsTabs /><KeysPage /></>} />
                      <Route path="/models/chat" element={<><ModelsTabs /><FallbackPage /></>} />
                      <Route path="/models/chat/:id" element={<ModelDetailPage />} />
                      <Route path="/models/fusion" element={<Navigate to="/models/local" replace />} />
                      <Route path="/models/embeddings" element={<Navigate to="/models/local" replace />} />
                      <Route path="/models/embeddings/:id" element={<Navigate to="/models/local" replace />} />
                      <Route path="/models/image" element={<Navigate to="/models/local" replace />} />
                      <Route path="/models/image/:id" element={<Navigate to="/models/local" replace />} />
                      <Route path="/models/video" element={<Navigate to="/models/local" replace />} />
                      <Route path="/models/video/:id" element={<Navigate to="/models/local" replace />} />
                      <Route path="/models/audio" element={<Navigate to="/models/local" replace />} />
                      <Route path="/models/audio/:id" element={<Navigate to="/models/local" replace />} />
                      <Route path="/models/transcription/:id" element={<Navigate to="/models/local" replace />} />
                      <Route path="/models/search" element={<Navigate to="/models/local" replace />} />
                      <Route path="/models/decision" element={<Navigate to="/models/local" replace />} />
                      <Route path="/playground" element={<KeepSearch to="/" />} />
                      <Route path="/agent" element={<AgentPage />} />
                      <Route path="/bots" element={<BotsPage />} />
                      <Route path="/local" element={<Navigate to="/models/local" replace />} />
                      <Route path="/setup" element={<Navigate to="/models/overview" replace />} />
                      <Route path="/keys" element={<KeepSearch to="/models/cloud" />} />
                      <Route path="/agents" element={<Navigate to="/connect" replace />} />
                      <Route path="/connect" element={<ConnectPage />} />
                      <Route path="/fallback" element={<Navigate to="/models/chat" replace />} />
                      <Route path="/activity" element={<Navigate to="/activity/requests" replace />} />
                      <Route path="/activity/requests" element={<><ActivityTabs /><LogsPage /></>} />
                      <Route path="/activity/usage" element={<><ActivityTabs /><AnalyticsPage /></>} />
                      <Route path="/activity/scheduled" element={<Navigate to="/agent?tab=scheduled" replace />} />
                      <Route path="/analytics" element={<Navigate to="/activity/usage" replace />} />
                      <Route path="/logs" element={<Navigate to="/activity/requests" replace />} />
                      <Route path="/premium" element={<Navigate to="/" replace />} />
                      <Route path="/test" element={<Navigate to="/" replace />} />
                      <Route path="/health" element={<Navigate to="/models/cloud" replace />} />
                      <Route path="*" element={<NotFoundPage />} />
                    </Routes>
                    </Suspense>
                  </PageBoundary>
                </PageContainer>
                <Toaster />
                <CommandPalette />
                <NewBuildPrompt />
              </AppShell>
            </AuthGate>
          </BrowserRouter>
        </I18nProvider>
      </ThemeProvider>
    </QueryClientProvider>
  )
}

export default App
