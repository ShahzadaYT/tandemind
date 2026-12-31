// Chat > Agent: client side of /api/agent (server/src/services/agent.ts).
import { API_BASE, apiFetch, getToken } from './api'

export type RunStatus = 'running' | 'waiting' | 'done' | 'stopped' | 'limit' | 'error'

/** When the chosen model hits a limit: ask to continue on a cloud model, just do it, or stop. */
export type CloudHelp = 'ask' | 'auto' | 'off'
export const DEFAULT_MAX_STEPS = 50
export const MAX_STEPS_CAP = 200
export const CLOUD_HELP_KEY = 'agent.cloudHelp'
export const MAX_STEPS_KEY = 'agent.maxSteps'
export const ALLOW_WEB_KEY = 'agent.allowWeb'

export interface AgentRunSettings {
  maxSteps: number
  allowWeb: boolean
  cloudHelp: CloudHelp
}

export function clampMaxSteps(n: number): number {
  if (!Number.isFinite(n) || n < 1) return DEFAULT_MAX_STEPS
  return Math.min(MAX_STEPS_CAP, Math.max(1, Math.floor(n)))
}

export function readCloudHelp(): CloudHelp {
  try {
    const v = localStorage.getItem(CLOUD_HELP_KEY)
    return v === 'auto' || v === 'off' ? v : 'ask'
  } catch { return 'ask' }
}

export function readMaxSteps(): number {
  try {
    const raw = localStorage.getItem(MAX_STEPS_KEY)
    if (!raw) return DEFAULT_MAX_STEPS
    return clampMaxSteps(Number(raw))
  } catch { return DEFAULT_MAX_STEPS }
}

export function readAllowWeb(): boolean {
  try {
    const raw = localStorage.getItem(ALLOW_WEB_KEY)
    return raw === 'false' ? false : true
  } catch { return true }
}

export function readAgentSettings(): AgentRunSettings {
  return { maxSteps: readMaxSteps(), allowWeb: readAllowWeb(), cloudHelp: readCloudHelp() }
}

export function writeAgentSettings(next: AgentRunSettings): void {
  try {
    localStorage.setItem(MAX_STEPS_KEY, String(clampMaxSteps(next.maxSteps)))
    localStorage.setItem(ALLOW_WEB_KEY, String(next.allowWeb))
    localStorage.setItem(CLOUD_HELP_KEY, next.cloudHelp)
  } catch { /* the choice just will not persist */ }
}

export interface AgentStep {
  id: number
  kind: 'model' | 'tool' | 'final' | 'error'
  at: number
  text?: string
  model?: string
  tool?: string
  args?: Record<string, unknown>
  needsApproval?: boolean
  status?: 'pending' | 'approved' | 'denied' | 'done' | 'failed'
  /** where this step's model call was routed: your PC or a cloud model */
  route?: import('@/components/route-line').RouteInfo
  /** run_command: approving it runs it so it can only change files in the working folder */
  protected?: boolean
  /** this may be allowed for good in this folder */
  canAlways?: 'command' | 'files'
  always?: boolean
  /** final: what the steps of the job really show */
  proof?: { ok: boolean; text: string }[]
  result?: string
}

export interface AgentFile { id: string; name: string; kind: string }
/** A photo or clip an extension made, or is making. */
export interface AgentResult { n: number; state: 'waiting' | 'done' | 'failed'; kind?: 'image' | 'video'; name?: string; error?: string; model?: string; review?: { state: 'looking' | 'done'; problems?: string[] } }

export interface AgentRun {
  id: string
  task: string
  folder: string
  status: RunStatus
  maxSteps: number
  modelCalls: number
  allowWeb: boolean
  skills?: string[]
  /** id of the first run in the conversation */
  root?: string
  /** a cloud model took this run over */
  onCloud?: boolean
  /** files this run created or changed */
  changed?: string[]
  /** the person approved guarded tools for this session */
  sessionApproved?: boolean
  /** what the person attached to this message */
  files?: AgentFile[]
  undone?: boolean
  /** the agent's own list of steps for a longer job */
  plan?: { text: string; done: boolean }[]
  /** what this job taught, offered as a skill */
  lesson?: { state: 'thinking' | 'offered' | 'saved' | 'dismissed' | 'nothing'; name?: string; description?: string; body?: string; replaces?: string; why?: string }
  steps: AgentStep[]
}

export interface AgentThread { id: string; title: string; folder: string; updatedAt: number; /** It stopped to ask the person something. */ waiting?: boolean }
export const listAgentThreads = () => apiFetch<AgentThread[]>('/api/agent/threads')
export const getAgentThread = (id: string) => apiFetch<{ runs: AgentRun[] }>(`/api/agent/threads/${id}`)
export const deleteAgentThread = (id: string) => apiFetch<{ success: boolean }>(`/api/agent/threads/${id}`, { method: 'DELETE' })

export const isActive = (s: RunStatus) => s === 'running' || s === 'waiting'

export const startAgentRun = (body: { task: string; folder: string; model?: string; mode?: string; maxSteps?: number; keepGoing?: boolean; allowWeb?: boolean; skills?: string[]; followUp?: string; cloudHelp?: CloudHelp; files?: { id: string; name: string }[] }) =>
  apiFetch<AgentRun>('/api/agent/runs', { method: 'POST', body: JSON.stringify(body) })
export const getAgentRun = (id: string) => apiFetch<AgentRun>(`/api/agent/runs/${id}`)
export const approveAgentStep = (id: string, stepId: number, approve: boolean, unprotected = false, session = false, always = false) =>
  apiFetch<{ success: boolean }>(`/api/agent/runs/${id}/approve`, { method: 'POST', body: JSON.stringify({ stepId, approve, ...(unprotected ? { unprotected } : {}), ...(session ? { session } : {}), ...(always ? { always } : {}) }) })
export const undoAgentRun = (id: string) =>
  apiFetch<{ restored: string[]; skipped: string[] }>(`/api/agent/runs/${id}/undo`, { method: 'POST', body: '{}' })
export const learnFromRun = (id: string) => apiFetch(`/api/agent/runs/${id}/learn`, { method: 'POST' })
export const answerAgentLesson = (id: string, save: boolean) =>
  apiFetch(`/api/agent/runs/${id}/lesson`, { method: 'POST', body: JSON.stringify({ save }) })
export const stopAgentRun = (id: string) =>
  apiFetch<{ success: boolean }>(`/api/agent/runs/${id}/stop`, { method: 'POST', body: '{}' })

export const getAgentResults = (id: string) => apiFetch<{ results: AgentResult[] }>(`/api/agent/runs/${id}/results`)
export const judgeAgentResult = (id: string, n: number, verdict: 'used' | 'changed') =>
  apiFetch<{ success: boolean }>(`/api/agent/runs/${id}/results/${n}/verdict`, { method: 'POST', body: JSON.stringify({ verdict }) })
export async function agentMedia(path: string): Promise<Blob> {
  const token = getToken()
  const res = await fetch(`${API_BASE}${path}`, { headers: token ? { Authorization: `Bearer ${token}` } : {} })
  if (!res.ok) throw new Error('That file is no longer on this PC')
  return res.blob()
}

export const FOLDER_KEY = 'agent.folder'

/** The questions of a helper step, whatever shape the model sent them in. */
export const helperQuestions = (s: AgentStep): string[] => {
  const q = s.args?.questions
  return (Array.isArray(q) ? q : [q]).filter((x): x is string => typeof x === 'string')
}

/** One line a person can read: what the step does. */
export function describeStep(s: AgentStep): string {
  const a = s.args ?? {}
  switch (s.tool) {
    case 'write_file': return `Write ${String(a.path ?? '?')}`
    case 'edit_file': return `Change ${String(a.path ?? '?')}`
    case 'edit_lines': return `Change lines ${String(a.start_line ?? '?')}-${String(a.end_line ?? '?')} in ${String(a.path ?? '?')}`
    case 'repo_map': return `Map ${String(a.path ?? '.')}`
    case 'search_files': return `Search the folder for “${String(a.query ?? '?')}”`
    case 'use_cloud': return 'Hand over to a cloud model'
    case 'send_to_cloud': return 'Use a cloud model with your files'
    case 'run_command': return `Run: ${String(a.command ?? '?')}`
    case 'start_program': return `Start and keep running: ${String(a.command ?? '?')}`
    case 'read_program': return a.wait_for ? `Wait for “${String(a.wait_for)}”` : 'See what the program says'
    case 'stop_program': return 'Stop the program'
    case 'view_image': return `Look at ${String(a.path ?? '?')}`
    case 'look_back': return `Look back at ${a.step ? `step ${String(a.step)}` : `“${String(a.query ?? '?')}”`}`
    case 'helper': return `Ask ${a.where === 'cloud' ? 'the cloud' : 'a helper on this PC'}: ${helperQuestions(s).join(' | ') || '?'}`
    case 'read_file': return `Read ${String(a.path ?? '?')}`
    case 'list_folder': return `List ${String(a.path ?? '.')}`
    case 'web_search': return `Search the web: ${String(a.query ?? '?')}`
    case 'fetch_url': return `Fetch ${String(a.url ?? '?')}`
    case 'find_tool': return `Look for a tool: ${String(a.query ?? '?')}`
    case 'read_skill_file': return `Open the skill ${String(a.skill ?? '?')}`
    case 'recall': return `Look in memory: ${String(a.query ?? '?')}`
    case 'remember': return `Remember: ${String(a.text ?? '?')}`
    case 'project_notes': return a.add ? `Project file: ${String(a.add)}` : `Project file: remove "${String(a.remove ?? '?')}"`
    default:
      if (s.tool?.startsWith('ext_')) return `Extension ${s.tool.slice(4)} ${JSON.stringify(s.args ?? {})}`
      return s.tool ?? s.kind
  }
}

export const STATUS_LABEL: Record<RunStatus, string> = {
  running: 'Working',
  waiting: 'Waiting for you',
  done: 'Done',
  stopped: 'Stopped',
  limit: 'Step limit reached',
  error: 'Failed',
}

/** The run as Markdown, saved into History when it ends. */
export function runToMarkdown(run: AgentRun): string {
  const lines = [`**Working folder:** \`${run.folder}\``, '']
  for (const s of run.steps) {
    if (s.kind === 'tool') lines.push(`- ${describeStep(s)} — ${s.status === 'denied' ? 'refused' : s.status === 'failed' ? 'failed' : 'ok'}`)
    else if (s.kind === 'error') lines.push('', `_${s.text}_`)
  }
  const final = run.steps.find(s => s.kind === 'final')
  if (final?.text) lines.push('', final.text)
  return lines.join('\n')
}

export function runModel(run: AgentRun): string | undefined {
  return [...run.steps].reverse().find(s => s.model)?.model
}


/** Plain-words warnings for a command the person is about to approve. A prompt to read it, not a safety check. */
const COMMAND_RISKS: [RegExp, string][] = [
  [/\b(rm|del|erase|rmdir|rd|remove-item|ri)\b/i, 'This deletes files.'],
  [/\b(curl|wget|iwr|irm|invoke-webrequest|invoke-restmethod|scp|ftp)\b/i, 'This talks to the internet.'],
  [/(^|[\s"'=])([a-z]:[\\/]|~|\.\.[\\/]|%userprofile%|\$env:|\/(etc|usr|home)\b)/i, 'This mentions places outside the working folder.'],
  [/\b(reg|regedit|schtasks|shutdown|format|diskpart|bcdedit|netsh|takeown|icacls|runas|set-executionpolicy)\b/i, 'This can change Windows itself.'],
  [/\b(npm|pnpm|yarn|pip|pip3|winget|choco)\s+(i|install|add)\b/i, 'This installs software.'],
  [/-enc(odedcommand)?\b|frombase64string|base64\s+-d/i, 'This hides what it does. Refuse it unless you know why.'],
]
export function commandWarnings(command: string): string[] {
  return COMMAND_RISKS.filter(([re]) => re.test(command)).map(([, text]) => text)
}
