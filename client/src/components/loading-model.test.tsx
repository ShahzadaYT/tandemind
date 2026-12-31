// @vitest-environment jsdom
//
// The card at the top: who has the graphics card while something waits. And what the agent shows about its work.
import { afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { MemoryRouter } from 'react-router-dom'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cardTime } from '@/lib/card-time'
import { LoadingModel } from './loading-model'
import { EngineChip } from './shell/engine-chip'
import { MemoryPanel } from './memory-panel'
import { AgentPanel } from './playground/agent-panel'
import { ProjectsTab } from './projects-tab'

const api = vi.fn()
vi.mock('@/lib/api', () => ({ apiFetch: (...a: unknown[]) => api(...a) }))
let root: Root
let box: HTMLDivElement
beforeAll(() => { (globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true })
beforeEach(() => { box = document.createElement('div'); document.body.appendChild(box); root = createRoot(box); localStorage.clear(); api.mockReset() })
afterEach(() => { act(() => root.unmount()); box.remove() })

const wait = () => act(async () => { await new Promise(r => setTimeout(r, 40)) })
const show = async (el: React.ReactElement, answers: (url: string, method?: string) => unknown) => {
  api.mockImplementation(async (u: string, o?: RequestInit) => answers(u, o?.method))
  await act(async () => { root.render(<MemoryRouter><QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>{el}</QueryClientProvider></MemoryRouter>) })
  await wait()
}
const press = async (name: string) => {
  // A busy PC needs longer than one wait to show the button.
  for (let i = 0; i < 25 && ![...box.querySelectorAll('button')].some(b => b.textContent?.trim() === name); i++) await wait()
  await act(async () => { [...box.querySelectorAll('button')].find(b => b.textContent?.trim() === name)!.click() })
  await wait()
}

it('says who has the card for a moment, then leaves it to the sidebar', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  try {
    api.mockResolvedValue({ state: { status: 'idle', card: { by: 'ComfyUI', since: 1, waiting: 1 } } })
    await act(async () => { root.render(<MemoryRouter><QueryClientProvider client={new QueryClient()}><LoadingModel /></QueryClientProvider></MemoryRouter>) })
    await act(async () => { await vi.advanceTimersByTimeAsync(1000) })
    expect(box.textContent).toContain('Waiting for ComfyUI to finish')
    await act(async () => { await vi.advanceTimersByTimeAsync(6000) })
    expect(box.textContent).toBe('')
  } finally { vi.useRealTimers() }
})

it('lets the person go first from the sidebar, only while something waits', async () => {
  const card = { by: 'ComfyUI', since: Date.now() - 60_000, usualSec: 300, waiting: 0 }
  await show(<EngineChip />, () => ({ state: { status: 'idle', card } }))
  expect(box.textContent).toContain('ComfyUI has the card')
  expect(box.querySelector('button')).toBeNull()
  act(() => root.unmount()); root = createRoot(box)
  await show(<EngineChip />, () => ({ state: { status: 'idle', card: { ...card, waiting: 1 } } }))
  await press('Use it now')
  expect(api).toHaveBeenCalledWith('/api/engine/card', { method: 'POST', body: '{"now":true}' })
})

it('takes the model off the card and puts it back', async () => {
  const model = { id: 'q', name: 'Qwen4', path: 'C:/q.gguf' }
  await show(<EngineChip />, () => ({ state: { status: 'ready', model, busy: 0 } }))
  await press('Drop from GPU')
  expect(api).toHaveBeenCalledWith('/api/engine/unload', { method: 'POST' })
  act(() => root.unmount()); root = createRoot(box); api.mockReset()
  await show(<EngineChip />, () => ({ state: { status: 'ready', model, busy: 1 } }))
  await press('Drop from GPU')
  expect(api).not.toHaveBeenCalledWith('/api/engine/unload', expect.anything())
  await press('Stop its answer too?')
  expect(api).toHaveBeenCalledWith('/api/engine/unload', { method: 'POST' })
  act(() => root.unmount()); root = createRoot(box)
  await show(<EngineChip />, () => ({ state: { status: 'idle', dropped: model } }))
  await press('Load it again')
  expect(api).toHaveBeenCalledWith('/api/engine/load', { method: 'POST', body: '{"path":"C:/q.gguf"}' })
})

it('stays out of the way when nothing waits', async () => {
  await show(<LoadingModel />, () => ({ state: { status: 'idle', card: { by: 'SomeGame', since: Date.now(), waiting: 0 } } }))
  expect(box.textContent).toBe('')
})

it('tells the time in plain words', () => {
  expect(cardTime({ by: 'x', since: 0, usualSec: 300, waiting: 1 }, 60_000)).toBe('60 s so far, usually about 5 min')
  expect(cardTime({ by: 'x', since: 0, usualSec: 30, waiting: 1 }, 600_000)).toBe('10 min so far')
})

const run = (over: object) => ({ id: 'r1', task: 't', folder: 'C:\\w', status: 'done', maxSteps: 12, modelCalls: 1, allowWeb: false, extensionTools: [], skills: [], createdAt: 1, steps: [], ...over })

it('shows under the answer what was really checked', async () => {
  const done = run({ steps: [{ id: 1, kind: 'final', at: 1, text: 'Done.', proof: [{ ok: true, text: 'Passed: npm test' }, { ok: false, text: 'Not run or read back after the last change: a.py' }] }] })
  await show(<AgentPanel model="auto" mode="" onSaved={() => {}} initialRuns={[done] as never} />, u => (u.startsWith('/api/agent/runs/') ? done : {}))
  const list = box.querySelector('[aria-label="What was checked"]')!
  expect(list.textContent).toContain('Passed: npm test')
  expect(list.querySelectorAll('[aria-label="Not shown"]')).toHaveLength(1)
})

it('offers "always" only where it is possible, and sends it', async () => {
  const asks = run({ status: 'waiting', steps: [{ id: 1, kind: 'tool', at: 1, tool: 'run_command', args: { command: 'npm test' }, status: 'pending', needsApproval: true, protected: true, canAlways: 'command' }] })
  await show(<AgentPanel model="auto" mode="" onSaved={() => {}} initialRuns={[asks] as never} />, u => (u.startsWith('/api/agent/runs/') ? asks : {}))
  await press('Always allow this command')
  expect(api).toHaveBeenCalledWith('/api/agent/runs/r1/approve', { method: 'POST', body: '{"stepId":1,"approve":true,"always":true}' })
})

it('lists what is allowed and takes it back', async () => {
  await show(<ProjectsTab onOpen={() => {}} />, u => (u === '/api/agent/allowed' ? { allowed: [{ id: 3, folder: 'C:\\w', kind: 'command', command: 'npm test' }] } : []))
  expect(box.textContent).toContain('npm test')
  await press('Ask again')
  expect(api).toHaveBeenCalledWith('/api/agent/allowed/3', { method: 'DELETE' })
})

it('opens the project file Tandemind wrote for itself', async () => {
  await show(<MemoryPanel />, u => (u === '/api/memory/files' ? { files: [{ id: 'w-1', folder: 'C:\\w', text: '# w', updatedAt: 1 }] } : { on: true, memories: [] }))
  await press('Open')
  expect(box.querySelector('textarea')!.value).toBe('# w')
})
