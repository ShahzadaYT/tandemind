// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { MemoryRouter } from 'react-router-dom'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { I18nProvider } from '@/i18n'
import en from '@/i18n/locales/en.json'
import { chatCommand } from '@/lib/chat-commands'
import ChatPage from './ChatPage'

const mic = vi.hoisted(() => ({ end: undefined as undefined | ((why: 'ended' | 'nothing') => void), cancelled: 0 }))
vi.mock('@/lib/voice', async original => ({
  ...await original<typeof import('@/lib/voice')>(),
  startRecording: async (onEnd?: (why: 'ended' | 'nothing') => void) => { mic.end = onEnd; return { stream: {}, level: () => 0, stop: async () => new Blob(['x']), cancel: () => { mic.cancelled++ } } },
  transcribe: async () => 'who won the race',
}))

let root: Root
let box: HTMLDivElement
let client: QueryClient
let saved: { url: string; method: string; body: Record<string, unknown> }[]
let chatBodies: Record<string, unknown>[]
let stream: ReadableStreamDefaultController<Uint8Array> | null
let hold = false
let pref = 'cloud-first'
let routes: (string | undefined)[] = []
let stored: Record<string, unknown> = {}

const json = (v: unknown, status = 200) => new Response(JSON.stringify(v), { status, headers: { 'Content-Type': 'application/json' } })
const frame = (o: unknown) => new TextEncoder().encode(`data: ${JSON.stringify(o)}\n\n`)
const PHOTO = { id: 'f1', ref: 'attachment:' + 'a'.repeat(64), kind: 'image', filename: 'cat.png', mime: 'image/png', sizeBytes: 10, estimatedTokens: 300 }
const NOTE = { id: 'f2', ref: 'attachment:' + 'b'.repeat(64), kind: 'document', filename: 'note.txt', mime: 'text/plain', sizeBytes: 10, estimatedTokens: 5, extractedText: 'the secret word is plum' }

beforeAll(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
  window.matchMedia ??= vi.fn().mockReturnValue({ matches: false, addEventListener() {}, removeEventListener() {} })
  globalThis.ResizeObserver ??= class { observe() {} unobserve() {} disconnect() {} }
  URL.createObjectURL ??= () => 'blob:x'
  URL.revokeObjectURL ??= () => {}
})
beforeEach(() => {
  localStorage.clear()
  saved = []; chatBodies = []; stream = null; hold = false; pref = 'cloud-first'; routes = []; stored = {}; mic.end = undefined; mic.cancelled = 0
  box = document.body.appendChild(document.createElement('div'))
  root = createRoot(box)
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  vi.stubGlobal('fetch', vi.fn(async (input: string | URL, init?: RequestInit) => {
    const url = String(input)
    if (url.includes('/api/settings/api-key')) return json({ apiKey: 'k' })
    if (url.includes('/api/voice/status')) return json({ localWhisper: { installed: speech, supported: true, downloading: null, downloadBytes: { fast: 1, all: 1 } }, cloudSttAvailable: false, ttsAvailable: false, localOnly: true })
    if (url.includes('/api/search/engines')) return json([{ id: 1, platform: 'tavily', engineId: 'tavily', displayName: 'Tavily', priority: 1, enabled: true, healthyKeyCount: 1, keyCount: 1 }])
    if (url.includes('/api/search/status')) return json({ status: 'ready', engines: [{ engine: 'tavily', platform: 'tavily', state: 'ready' }], missing_from_catalog: [], catalog: {} })
    if (url.includes('/v1/search')) return json({ query: 'q', provider: 'tavily', engine: 'tavily', results: [{ title: 'Race report', url: 'https://example.com/a', content: 'Ada won.', score: 1 }] })
    if (url.includes('/api/attachments/ingest')) return json({ attachments: [((init!.body as FormData).get('files') as File).name === 'cat.png' ? PHOTO : NOTE] })
    if (url.includes('/api/conversations')) {
      const method = init?.method ?? 'GET'
      if (method === 'GET' && !/conversations\/\d+/.test(url)) return json([])
      const body = init?.body ? JSON.parse(String(init.body)) : {}
      saved.push({ url, method, body })
      const id = Number(/conversations\/(\d+)/.exec(url)?.[1] ?? 7)
      return json({ id, title: body.title ?? 'T', messages: body.messages ?? [], ...(method === 'GET' ? stored : {}) })
    }
    if (url.includes('/v1/chat/completions')) {
      chatBodies.push(JSON.parse(String(init!.body)))
      routes.push((init!.headers as Record<string, string>)['x-hub-mode'])
      const body = new ReadableStream<Uint8Array>({
        start(c) {
          stream = c
          init!.signal!.addEventListener('abort', () => c.error(new DOMException('stopped', 'AbortError')))
          c.enqueue(frame({ choices: [{ delta: { content: 'Ada ' } }] }))
          if (!hold) { c.enqueue(frame({ choices: [{ delta: { content: 'won [1].' } }] })); c.close() }
        },
      })
      return new Response(body, { headers: { 'Content-Type': 'text/event-stream' } })
    }
    if (url.includes('/api/local/status')) return json({ routePref: pref, defaultMode: '' })
    if (url.includes('/api/engine')) return json({ models: [], state: { status: 'idle' } })
    if (url.includes('/api/media')) return json({ models: [] })
    if (/fallback$|profiles/.test(url)) return json([])
    return json({})
  }))
})
let speech = true
afterEach(() => { act(() => root.unmount()); box.remove(); document.body.innerHTML = ''; client.clear(); vi.unstubAllGlobals(); speech = true })

const tick = (ms = 0) => act(async () => { await new Promise(r => setTimeout(r, ms)) })
async function until(check: () => unknown) { for (let i = 0; i < 100 && !check(); i++) await tick(10); expect(check()).toBeTruthy() }
async function open() {
  await act(async () => root.render(<QueryClientProvider client={client}><I18nProvider initialLocale="en"><MemoryRouter><ChatPage /></MemoryRouter></I18nProvider></QueryClientProvider>))
  await tick(20)
}
const button = (name: string) => [...document.querySelectorAll<HTMLButtonElement>('button')].find(b => b.getAttribute('aria-label') === name || b.textContent === name)!
async function type(text: string) {
  const el = box.querySelector<HTMLTextAreaElement>('[data-testid="composer"] textarea')!
  await act(async () => { Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(el, text); el.dispatchEvent(new Event('input', { bubbles: true })) })
}
const last = () => saved.at(-1)!.body.messages as Record<string, unknown>[]

describe('Chat page', () => {
  it('sends a document as labelled text and saves it beside the typed words', async () => {
    await open()
    await act(async () => {
      const drop = new Event('drop', { bubbles: true }) as Event & { dataTransfer?: unknown }
      drop.dataTransfer = { types: ['Files'], files: [new File(['x'], 'note.txt', { type: 'text/plain' })] }
      window.dispatchEvent(drop)
    })
    await until(() => box.textContent!.includes('note.txt') && !box.textContent!.includes('Reading…'))
    await type('What is the word?')
    await act(async () => button(en.playground.send).click())
    await until(() => box.textContent!.includes('won [1]') || box.textContent!.includes('won'))
    const sent = JSON.stringify((chatBodies[0].messages as unknown[]).at(-1))
    expect(sent).toContain('the secret word is plum')
    expect(sent).toContain('note.txt')
    await until(() => last()?.length === 2)
    expect(last()[0]).toMatchObject({ role: 'user', content: 'What is the word?', files: [{ filename: 'note.txt', kind: 'document' }] })
    expect(box.querySelector('[aria-label="Files to send"]')).toBeNull()
  })

  it('voice search: a pause sends the question, looks it up first and shows the sources', async () => {
    await open()
    await act(async () => chatCommand({ do: 'voice-search' }))
    await until(() => mic.end)
    await act(async () => mic.end!('ended'))
    await until(() => last()?.length === 2)
    const system = (chatBodies[0].messages as { role: string; content: string }[]).filter(m => m.role === 'system').map(m => m.content).join()
    expect(system).toContain('Ada won.')
    expect(last()[1]).toMatchObject({ meta: { webSearch: { engine: 'Tavily', sources: [{ url: 'https://example.com/a' }] } } })
    expect(box.textContent).toContain('who won the race')
    expect(box.textContent).toContain('Web search')
  })

  it.each(['pause', 'Send'])('dictation is sent after a %s, with what was typed before it', async how => {
    await open()
    await type('Tell me')
    await act(async () => button('Dictate').click())
    await until(() => button('Dictate').getAttribute('aria-pressed') === 'true')
    await act(async () => { if (how === 'pause') mic.end!('ended'); else button(en.playground.send).click() })
    await until(() => chatBodies.length === 1)
    expect((chatBodies[0].messages as { content: string }[]).at(-1)!.content).toContain('Tell me who won the race')
  })

  it('pressing the microphone again only writes it down', async () => {
    await open()
    await type('Tell me')
    await act(async () => button('Dictate').click())
    await until(() => button('Dictate').getAttribute('aria-pressed') === 'true')
    await act(async () => button('Dictate').click())
    await until(() => box.querySelector<HTMLTextAreaElement>('[data-testid="composer"] textarea')?.value === 'Tell me who won the race')
    expect(chatBodies).toHaveLength(0)
  })

  it('without speech recognition the microphone offers the download', async () => {
    speech = false
    await open()
    await act(async () => button('Dictate').click())
    await until(() => document.body.textContent!.includes('Talk instead of typing'))
    expect(mic.end).toBeUndefined()
  })

  it('Stop keeps the part that had arrived, and a new chat leaves it saved', async () => {
    hold = true
    await open()
    await type('Hi')
    await act(async () => button(en.playground.send).click())
    await until(() => box.textContent!.includes('Ada') && stream)
    await act(async () => button('Stop').click())
    await until(() => last()?.length === 2)
    expect(last()[1]).toMatchObject({ role: 'assistant', content: 'Ada ' })
    expect(last()[1]).not.toHaveProperty('streaming')
    await act(async () => chatCommand({ do: 'new' }))
    expect(box.textContent).toContain('What are we working on?')
    expect(localStorage.getItem('playground.conversationId')).toBeNull()
  })

  const ask = async (text: string) => { await type(text); await act(async () => button(en.playground.send).click()) }
  const picker = () => [...box.querySelectorAll<HTMLButtonElement>('button')].find(b => b.getAttribute('aria-label')?.startsWith('Model: '))!
  const pickRoute = async (title: string) => {
    await act(async () => picker().click())
    await until(() => [...document.querySelectorAll('[role="menuitem"]')].some(m => m.textContent!.includes(title)))
    await act(async () => ([...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find(m => m.textContent!.includes(title))!).click())
  }

  it('an answer goes on while another chat is open, is saved to its own chat, and is there again when you come back', async () => {
    hold = true
    await open()
    await ask('Hi')
    await until(() => box.textContent!.includes('Ada') && stream && localStorage.getItem('playground.conversationId') === '7')
    const first = stream!
    stored = { title: 'Other', messages: [{ role: 'user', content: 'other chat' }], model: 'auto', hubMode: 'cloud' }
    await act(async () => chatCommand({ do: 'open', id: 8 }))
    await until(() => box.textContent!.includes('other chat'))
    expect(button(en.playground.send)).toBeTruthy() // free to ask here meanwhile
    await act(async () => first.enqueue(frame({ choices: [{ delta: { content: 'won.' } }] })))
    await tick(20)
    expect(box.textContent).not.toContain('Ada won.')
    stored = {}
    await act(async () => chatCommand({ do: 'open', id: 7 }))
    await until(() => box.textContent!.includes('Ada won.'))
    expect(button('Stop')).toBeTruthy()
    await act(async () => chatCommand({ do: 'new' }))
    saved = []
    await act(async () => { first.enqueue(frame({ choices: [{ delta: { content: ' Twice.' } }] })); first.close() })
    await until(() => saved.length)
    expect(saved[0].url).toContain('/conversations/7')
    expect(Object.keys(saved[0].body)).toEqual(['messages']) // not the name or route of the chat now open
    expect(last()[1]).toMatchObject({ content: 'Ada won. Twice.' })
    expect(box.textContent).not.toContain('Twice')
  })

  it('every chat has its own route: nothing picked follows the app, a pick is saved with the chat and never changes the app', async () => {
    await open()
    await ask('one')
    await until(() => last()?.length === 2)
    expect(routes).toEqual([undefined])
    expect(picker().textContent).toContain('Auto · Cloud')
    await pickRoute('Auto · Local only')
    await until(() => saved.at(-1)!.body.hubMode === 'private')
    expect(saved.at(-1)!.body).not.toHaveProperty('messages')
    await ask('two')
    await until(() => routes.length === 2)
    expect(routes[1]).toBe('private')
    await pickRoute('Auto · Smart Mix')
    await until(() => box.textContent!.includes('Auto · Smart'))
    await until(() => button(en.playground.send))
    await ask('three')
    await until(() => routes.length === 3)
    expect(routes[2]).toBe('smart')
    stored = { messages: [], model: 'auto', hubMode: 'cloud' }
    await act(async () => chatCommand({ do: 'open', id: 8 }))
    await until(() => picker().textContent!.includes('Auto · Cloud'))
    const puts = vi.mocked(fetch).mock.calls.filter(([u]) => /route-pref|default-mode/.test(String(u)))
    expect(puts).toHaveLength(0)
  })

  it('Private for the whole app is a lock: a chat set to the cloud does not open it', async () => {
    pref = 'local-only'
    stored = { messages: [], model: 'auto', hubMode: 'cloud' }
    localStorage.setItem('playground.conversationId', '8')
    await open()
    await until(() => picker().textContent!.includes('Auto · Local'))
    await pickRoute('Auto · Cloud only')
    expect(picker().textContent).toContain('Auto · Local')
    await ask('hello')
    await until(() => routes.length === 1)
    expect(routes[0]).toBeUndefined()
  })
})
