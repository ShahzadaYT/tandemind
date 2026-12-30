/** @vitest-environment jsdom */
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { AgentPanel } from './agent-panel'
import type { AgentRun } from '@/lib/agent'

const apiFetch = vi.hoisted(() => vi.fn())
vi.mock('@/lib/api', async (orig) => ({ ...(await orig<object>()), apiFetch }))
;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const run = { id: 'r1', root: 'r1', task: 'make a clip', folder: 'C:\\w', status: 'done', maxSteps: 12, modelCalls: 1, allowWeb: false,
  steps: [{ id: 1, kind: 'tool', at: 1, tool: 'ext_mythicframe_mf_create', status: 'done', args: { prompt: 'a dog' } }, { id: 2, kind: 'final', at: 2, text: 'Here it is.' }] } as AgentRun
const sha = 'a'.repeat(64)
let el: HTMLDivElement; let root: Root; let started: Record<string, unknown>[]
const wait = async (ok: () => unknown) => { for (let i = 0; i < 80 && !ok(); i++) await act(async () => { await new Promise(r => setTimeout(r, 20)) }); expect(ok()).toBeTruthy() }
const button = (name: string) => [...el.querySelectorAll('button')].find(b => b.textContent?.includes(name) || b.getAttribute('aria-label') === name)

beforeEach(async () => {
  started = []
  URL.createObjectURL = () => 'blob:x'; URL.revokeObjectURL = () => {}
  apiFetch.mockImplementation(async (u: string, init?: { method?: string; body?: string }) => {
    if (u === '/api/agent/runs' && init?.method === 'POST') { started.push(JSON.parse(init.body!)); return { ...run, id: 'r2', steps: [] } }
    if (u === '/api/agent/runs/r1') return run
    if (u === '/api/agent/runs/r1/results') return { results: [{ n: 0, state: 'done', kind: 'image', name: 'dog.png', model: 'z-image', review: { state: 'done', problems: ['The dog has two heads.'] } }, { n: 1, state: 'waiting' }] }
    if (u.startsWith('/api/agent/runs/r2')) return u.endsWith('results') ? { results: [] } : { ...run, id: 'r2', steps: [] }
    return u === '/api/agent/runs/r1/results/0/verdict' ? { success: true } : u.startsWith('/api/skills') ? [] : {}
  })
  vi.stubGlobal('fetch', vi.fn(async (u: string) => (u.includes('/ingest')
    ? new Response(JSON.stringify({ attachments: [{ id: sha, ref: `attachment:${sha}`, kind: 'image', filename: 'dog.png', mime: 'image/png', sizeBytes: 3, estimatedTokens: 1 }] }))
    : new Response(new Blob(['png'], { type: 'image/png' })))))
  el = document.body.appendChild(document.createElement('div'))
  root = createRoot(el)
  await act(async () => { root.render(<QueryClientProvider client={new QueryClient()}><AgentPanel model="auto" mode="" onSaved={() => {}} initialRuns={[run]} /></QueryClientProvider>) })
})
afterEach(() => { act(() => root.unmount()); el.remove(); vi.unstubAllGlobals(); apiFetch.mockReset(); localStorage.clear() })

it('shows what was made, and Change it puts it in the next message with the file', async () => {
  await wait(() => el.querySelector('img[alt="dog.png"]'))
  expect(el.textContent).toContain('It appears here when it is ready')
  await act(async () => { button('Change it')!.click() })
  await wait(() => el.querySelector('[aria-label="Files to send"]') && !button('Reading…'))
  const box = el.querySelector<HTMLTextAreaElement>('textarea[aria-label="Reply to the agent…"]')!
  expect(box.value).toBe('Change this: ')
  expect(apiFetch.mock.calls.find(c => c[0] === '/api/agent/runs/r1/results/0/verdict')?.[1].body).toBe('{"verdict":"changed"}')
  await act(async () => { button('Send')!.click() })
  await wait(() => started.length)
  expect(started[0]).toMatchObject({ task: 'Change this:', followUp: 'r1', files: [{ id: sha, name: 'dog.png' }] })
  expect(String(vi.mocked(fetch).mock.calls.find(c => String(c[0]).includes('/ingest'))![0])).toContain('keep=1')
  expect(el.querySelector('[aria-label="Files to send"]')).toBeNull()
})

it('has the microphone and attach buttons of the normal chat', async () => {
  await wait(() => button('Dictate'))
  expect(button('Attach')).toBeTruthy()
  expect(button('Voice search')).toBeFalsy()
})

it('says what the local model saw wrong, and Fix this writes the next message', async () => {
  await wait(() => button('Fix this'))
  expect(el.textContent).toContain('The dog has two heads.')
  await act(async () => { button('Fix this')!.click() })
  expect(el.querySelector<HTMLTextAreaElement>('textarea[aria-label="Reply to the agent…"]')!.value).toBe('Make it again and fix this: The dog has two heads.')
})
