/** @vitest-environment jsdom */
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { afterEach, expect, it, vi } from 'vitest'
import { AgentWorkspace } from './agent-workspace'

const apiFetch = vi.hoisted(() => vi.fn())
vi.mock('@/lib/api', async (orig) => ({ ...(await orig<object>()), apiFetch }))
;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
afterEach(() => { localStorage.clear(); apiFetch.mockReset() })

it('reopens the conversation that was open last time, ready for a reply', async () => {
  localStorage.setItem('agent.thread', 'r1')
  const run = { id: 'r1', root: 'r1', task: 'make notes', folder: 'C:\\w', status: 'done', maxSteps: 12, modelCalls: 1, allowWeb: true, steps: [{ id: 1, kind: 'final', at: 1, text: 'Notes are made.' }] }
  apiFetch.mockImplementation(async (u: string) => {
    if (u === '/api/agent/threads') return [{ id: 'r1', title: 'make notes', folder: 'C:\\w', updatedAt: 1 }]
    if (u === '/api/agent/threads/r1') return { runs: [run] }
    if (u === '/api/agent/runs/r1') return run
    return []
  })
  const el = document.createElement('div')
  document.body.appendChild(el)
  const root = createRoot(el)
  await act(async () => { root.render(<QueryClientProvider client={new QueryClient()}><AgentWorkspace model="auto" mode="" onSaved={() => {}} /></QueryClientProvider>) })
  for (let i = 0; i < 6; i++) await act(async () => { await new Promise(r => setTimeout(r, 40)) })
  expect(el.textContent).toContain('Notes are made.')
  expect(el.querySelector('textarea[aria-label="Reply to the agent…"]')).toBeTruthy()
  // Reopening must not file it in History a second time.
  expect(apiFetch.mock.calls.filter(c => String(c[0]).startsWith('/api/conversations'))).toEqual([])
  root.unmount()
})

it('marks the task that waits for the person', async () => {
  apiFetch.mockImplementation(async (u: string) => u === '/api/agent/threads'
    ? [{ id: 'a', title: 'sort files', folder: 'C:\\w', updatedAt: 2, waiting: true }, { id: 'b', title: 'make notes', folder: 'C:\\w', updatedAt: 1 }]
    : [])
  const el = document.createElement('div')
  document.body.appendChild(el)
  const root = createRoot(el)
  await act(async () => { root.render(<QueryClientProvider client={new QueryClient()}><AgentWorkspace model="auto" mode="" onSaved={() => {}} /></QueryClientProvider>) })
  for (let i = 0; i < 4; i++) await act(async () => { await new Promise(r => setTimeout(r, 30)) })
  expect([...el.querySelectorAll('nav li')].map(li => li.textContent)).toEqual(['Needs yousort files', 'make notes'])
  root.unmount()
})

it('shows the whole text a cloud helper would get, and offers no blanket yes', async () => {
  localStorage.setItem('agent.thread', 'r2')
  const run = { id: 'r2', root: 'r2', task: 'compare', folder: 'C:\\w', status: 'waiting', maxSteps: 12, modelCalls: 1, allowWeb: true, steps: [{ id: 1, kind: 'tool', at: 1, tool: 'helper', args: { where: 'cloud', questions: ['What is A?', 'What is B?'] }, needsApproval: true, status: 'pending' }] }
  apiFetch.mockImplementation(async (u: string) => {
    if (u === '/api/agent/threads') return [{ id: 'r2', title: 'compare', folder: 'C:\\w', updatedAt: 1, waiting: true }]
    if (u === '/api/agent/threads/r2') return { runs: [run] }
    if (u === '/api/agent/runs/r2') return run
    return []
  })
  const el = document.createElement('div')
  document.body.appendChild(el)
  const root = createRoot(el)
  await act(async () => { root.render(<QueryClientProvider client={new QueryClient()}><AgentWorkspace model="auto" mode="" onSaved={() => {}} /></QueryClientProvider>) })
  for (let i = 0; i < 6; i++) await act(async () => { await new Promise(r => setTimeout(r, 40)) })
  const card = el.querySelector('[aria-label="Approval needed"]')!
  expect(card.textContent).toContain('What is A?')
  expect(card.textContent).toContain('What is B?')
  expect([...card.querySelectorAll('button')].map(b => b.textContent)).toEqual(['Send this', "Don't send"])
  root.unmount()
})
