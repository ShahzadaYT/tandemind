// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, type ReactNode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, expect, it, vi } from 'vitest'
import type { AgentRun } from '@/lib/agent'

const answer = vi.fn(async () => ({})); const learn = vi.fn(async () => ({}))
vi.mock('@/lib/agent', async real => ({ ...await real<typeof import('@/lib/agent')>(), answerAgentLesson: (...a: unknown[]) => answer(...a as []), learnFromRun: (...a: unknown[]) => learn(...a as []) }))
import { LessonCard, PlanList } from './agent-lesson'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let el: HTMLDivElement; let root: Root | undefined
const clear = () => { act(() => root?.unmount()); root = undefined; el?.remove() }
afterEach(() => { clear(); vi.clearAllMocks() })
const run = (over: Partial<AgentRun>): AgentRun => ({ id: 'r1', task: 't', folder: 'C:/x', status: 'done', maxSteps: 50, modelCalls: 1, allowWeb: false, steps: [], ...over })
const show = (ui: ReactNode) => {
  el = document.body.appendChild(document.createElement('div')); root = createRoot(el)
  act(() => root!.render(<QueryClientProvider client={new QueryClient()}>{ui}</QueryClientProvider>))
}
const buttons = () => [...el.querySelectorAll('button')].map(b => b.textContent)
const press = (name: string) => act(async () => { [...el.querySelectorAll('button')].find(b => b.textContent === name)!.click() })
const offered = { state: 'offered' as const, name: 'Odd build', description: 'Use when a build needs the flag.', body: 'Run it with --odd.' }

it('shows the plan with what is done and what is next', () => {
  show(<PlanList run={run({ status: 'running', plan: [{ text: 'Look', done: true }, { text: 'Fix', done: false }, { text: 'Test', done: false }] })} />)
  expect(el.textContent).toContain('1 of 3 done')
  expect(el.querySelector('[aria-current=step]')!.textContent).toBe('Fix')
  expect(el.querySelectorAll('[aria-label=Open]')).toHaveLength(2)
})
it('offers a skill with its full text and sends the answer', async () => {
  show(<LessonCard run={run({ lesson: offered })} />)
  expect(el.textContent).toContain('Run it with --odd.')
  await press('Save skill')
  expect(answer).toHaveBeenCalledWith('r1', true)
})
it('says that it improves a skill that is already there', () => {
  show(<LessonCard run={run({ lesson: { ...offered, replaces: 'odd' } })} />)
  expect(buttons()).toEqual(['Improve skill', 'No thanks'])
})
it('a finished job can be turned into a skill by hand; a short one or a running one not', async () => {
  const steps = [1, 2, 3, 4].map(id => ({ id, kind: 'tool' as const, at: 1, tool: 'read_file' }))
  show(<LessonCard run={run({ steps })} />)
  await press('Make a skill from this')
  expect(learn).toHaveBeenCalledWith('r1')
  clear()
  show(<><LessonCard run={run({ steps: steps.slice(1) })} /><LessonCard run={run({ steps, status: 'running' })} /></>)
  expect(buttons()).toEqual([])
})
it('an answer that fails is shown', async () => {
  answer.mockRejectedValueOnce(new Error('There is nothing to answer any more'))
  show(<LessonCard run={run({ lesson: offered })} />)
  await press('No thanks')
  expect(el.querySelector('[role=alert]')!.textContent).toContain('nothing to answer')
})
