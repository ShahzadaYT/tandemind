// Agent > Scheduled and Bots: client side of /api/schedules.
import { apiFetch } from './api'
import { STATUS_LABEL, type AgentRun, type RunStatus } from './agent'

export type When =
  | { every: 'never' }
  | { every: 'once'; at: string }
  | { every: 'hours'; hours: number }
  | { every: 'weekdays'; time: string }
  | { every: 'month'; time: string; date: number }
  | { every: 'day'; time: string }
  | { every: 'week'; time: string; day: number }

export interface TeamStep {
  recipeId: string
  recipe?: string | null
  values: Record<string, string>
  note?: string
  model?: string
}

export interface Schedule {
  id: string
  recipeId: string
  recipe: string | null
  when: When
  enabled: boolean
  nextAt: number
  lastAt?: number
  lastStatus?: RunStatus | 'missed' | 'interrupted' | 'asking'
  lastMessage?: string
  runId?: string
  /** its run has stopped to ask for approval */
  waiting?: boolean
  name?: string
  model?: string
  steps?: TeamStep[]
  step?: number
  question?: string
  askedBy?: string
  /** the tool the running bot used last; empty before its first */
  doing?: string
  /** only the bot at `step` works */
  only?: boolean
}

export const listSchedules = () => apiFetch<Schedule[]>('/api/schedules')
export const addSchedule = (b: { recipeId: string; values: Record<string, string>; when: When; model?: string }) =>
  apiFetch<Schedule>('/api/schedules', { method: 'POST', body: JSON.stringify(b) })
export const addTeam = (b: { name: string; steps: TeamStep[]; when: When }) =>
  apiFetch<Schedule>('/api/schedules', { method: 'POST', body: JSON.stringify(b) })
export interface TeamLine { who: 'you' | 'bot' | 'app'; name?: string; text: string; at: number; model?: string; files?: string[]; /** counted by the app, not said by the bot */ web?: string }
export const teamChat = (id: string) => apiFetch<TeamLine[]>(`/api/schedules/${id}/chat`)
/** An answer to the bot that asked, a job for the bot at `step`, or a new round for all of them. */
export const talkToTeam = (id: string, text: string, step?: number) =>
  apiFetch<{ id: string }>(`/api/schedules/${id}/chat`, { method: 'POST', body: JSON.stringify({ text, ...(step === undefined ? {} : { step }) }) })
export const updateTeam = (id: string, b: { name: string; steps: TeamStep[]; when: When }) =>
  apiFetch<Schedule>(`/api/schedules/${id}`, { method: 'PUT', body: JSON.stringify(b) })
export const setScheduleEnabled = (id: string, enabled: boolean) =>
  apiFetch(`/api/schedules/${id}/enabled`, { method: 'POST', body: JSON.stringify({ enabled }) })
export const runScheduleNow = (id: string) => apiFetch<AgentRun>(`/api/schedules/${id}/run`, { method: 'POST', body: '{}' })
export const deleteSchedule = (id: string) => apiFetch(`/api/schedules/${id}`, { method: 'DELETE' })

export const DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday']

/** Whether it will start by itself again. The server says "never" with the largest number there is. */
export const willRun = (s: Pick<Schedule, 'enabled' | 'nextAt'>) => s.enabled && s.nextAt < Number.MAX_SAFE_INTEGER

export function whenText(w: When): string {
  if (w.every === 'never') return 'Only when you press Run now'
  if (w.every === 'once') return `Once, ${new Date(w.at).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' })}`
  if (w.every === 'weekdays') return `Every weekday at ${w.time}`
  if (w.every === 'month') return `Every month on day ${w.date} at ${w.time}`
  if (w.every === 'hours') return w.hours === 1 ? 'Every hour' : `Every ${w.hours} hours`
  return w.every === 'day' ? `Every day at ${w.time}` : `Every ${DAYS[w.day]} at ${w.time}`
}

export function statusText(s: Pick<Schedule, 'lastStatus' | 'runId' | 'waiting' | 'steps' | 'step'>): string {
  if (s.waiting) return 'Waiting for your approval'
  if (s.lastStatus === 'asking') return 'Waiting for your answer'
  if (s.runId) return s.steps && s.step !== undefined ? `Running bot ${s.step + 1} of ${s.steps.length}` : 'Running now'
  if (s.lastStatus === 'missed') return 'Missed'
  if (s.lastStatus === 'interrupted') return 'Interrupted'
  return s.lastStatus ? `Last run: ${STATUS_LABEL[s.lastStatus]}` : ''
}
