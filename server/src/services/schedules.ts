import { randomUUID } from 'node:crypto';
import { getDb, getSetting, setSetting } from '../db/index.js';
import { ANY_CLOUD, launchRun, modeForPick } from '../routes/agent.js';
import { getRun, hasReadPc, metStrangers, stopRun, type AgentRun } from './agent.js';
import { fillPrompt, loadRecipes, type Recipe } from './recipes.js';
import { dropChat, questionIn, say, teamChat, teamTask, webUse, type BotReport, type TeamLine } from './teams.js';
import type { Scheduler } from '../lib/scheduler.js';

// Scheduler: runs a recipe daily, weekly or every N hours, in this PC's local
// time. A scheduled run is an ordinary agent run, so writes and commands still
// wait for a person; nothing here can approve anything. The server files the
// finished run in History itself, because no page may be open to do it.
// A team is a schedule with steps: its recipes run one after another, each with
// the reports of the ones before it (services/teams.ts).

export type When =
  | { every: 'never' } // only when the person presses Run now
  | { every: 'once'; at: string } // local time, 2027-01-31T09:00
  | { every: 'hours'; hours: number }
  | { every: 'weekdays'; time: string }
  | { every: 'month'; time: string; date: number } // a short month: its last day
  | { every: 'day'; time: string }
  | { every: 'week'; time: string; day: number };

export type LastStatus = AgentRun['status'] | 'missed' | 'interrupted' | 'asking';

export interface TeamStep { recipeId: string; values: Record<string, string>; note?: string; /** missing: the app's own choice */ model?: string }

export interface Schedule {
  id: string;
  recipeId: string;
  values: Record<string, string>;
  when: When;
  enabled: boolean;
  nextAt: number;
  lastAt?: number;
  lastStatus?: LastStatus;
  lastMessage?: string;
  runId?: string;
  /** The model for a single recipe; a team has one per step. */
  model?: string;
  /** A team: its name and its bots. `recipeId` and `values` are those of the first one. */
  name?: string;
  steps?: TeamStep[];
  /** The step now running or asking; none between two rounds. */
  step?: number;
  /** The reports of this round so far. */
  before?: BotReport[];
  /** Each bot's own last report, for its next round. */
  reports?: string[];
  question?: string;
  /** What the person wrote for this round. */
  ask?: string;
  /** Only the bot at `step` works, not the ones after it. */
  only?: boolean;
  /** The run that asked. */
  askedBy?: string;
  /** What the kept reports may hold: something from this PC, text from outside. Never taken back. */
  readPc?: boolean;
  metStrangers?: boolean;
}

/** A due time older than this was slept or closed through: it is reported, not run late. */
export const GRACE_MS = 10 * 60_000;
/** A team does a longer job, so after a night's sleep it still runs. */
export const TEAM_GRACE_MS = 6 * 3600_000;
/** An unanswered approval holds the single scheduled slot; give it up after this. */
export const MAX_RUN_MS = 6 * 3600_000;
export const MAX_SCHEDULES = 50;
const TICK_MS = 5_000; // also how long a team's next bot waits for its turn
const MAX_REPORT = 20_000;
const KEY = 'schedules';

export function loadSchedules(): Schedule[] {
  try { const v = JSON.parse(getSetting(KEY) ?? '[]'); return Array.isArray(v) ? v : []; } catch { return []; }
}
const save = (list: Schedule[]) => setSetting(KEY, JSON.stringify(list));
function patch(id: string, p: Partial<Schedule>): void {
  save(loadSchedules().map(s => (s.id === id ? { ...s, ...p } : s)));
}

/** The first due time strictly after `from`. Calendar maths, so 09:00 stays 09:00 across DST. */
export function nextAfter(when: When, from: number): number {
  if (when.every === 'never') return Number.MAX_SAFE_INTEGER;
  if (when.every === 'once') { const t = new Date(when.at).getTime(); return t > from ? t : Number.MAX_SAFE_INTEGER; }
  if (when.every === 'hours') return from + when.hours * 3600_000;
  const [h, m] = when.time.split(':').map(Number);
  const d = new Date(from);
  d.setHours(h, m, 0, 0);
  const wrongDay = () => {
    if (when.every === 'week') return d.getDay() !== when.day;
    if (when.every === 'weekdays') return d.getDay() === 0 || d.getDay() === 6;
    return when.every === 'month' && d.getDate() !== Math.min(when.date, new Date(d.getFullYear(), d.getMonth() + 1, 0).getDate());
  };
  while (d.getTime() <= from || wrongDay()) {
    d.setDate(d.getDate() + 1);
    d.setHours(h, m, 0, 0);
  }
  return d.getTime();
}

export function addSchedule(input: Pick<Schedule, 'recipeId' | 'values' | 'when' | 'model' | 'name' | 'steps'>): Schedule {
  const s: Schedule = { id: randomUUID(), ...input, enabled: true, nextAt: nextAfter(input.when, Date.now()) };
  save([...loadSchedules(), s]);
  return s;
}

export function removeSchedule(id: string): boolean {
  const list = loadSchedules();
  const s = list.find(x => x.id === id);
  if (!s) return false;
  if (s.runId) stopRun(s.runId);
  save(list.filter(x => x.id !== id));
  dropChat(id);
  return true;
}

/** A team's chat. One from before there were chats starts with the reports it has. */
export function chatOf(s: Schedule): TeamLine[] {
  const lines = teamChat(s.id);
  return lines.length ? lines : (s.before ?? []).map(b => ({ who: 'bot', name: b.name, text: b.report, files: b.files, web: b.web, at: s.lastAt ?? 0 }));
}

/** Change a team. Its chat stays; the reports of the round go when the bots are other ones. */
export function updateTeam(id: string, input: Pick<Schedule, 'recipeId' | 'values' | 'when' | 'name' | 'steps'>): Schedule {
  const s = loadSchedules().find(x => x.id === id);
  if (!s?.steps) throw new Error('Team not found');
  if (live.has(id)) throw new Error('This team is working. Stop it first, or wait until it is done');
  const bots = (steps: TeamStep[]) => steps.map(b => b.recipeId).join();
  const gone = { step: undefined, question: undefined, askedBy: undefined, ask: undefined, only: undefined };
  patch(id, { ...input, ...gone, nextAt: nextAfter(input.when, Date.now()), ...(s.question ? { lastStatus: 'stopped' as const } : {}), ...(bots(input.steps!) === bots(s.steps) ? {} : { before: undefined, reports: undefined }) });
  return loadSchedules().find(x => x.id === id)!;
}

export function setScheduleEnabled(id: string, enabled: boolean): boolean {
  const s = loadSchedules().find(x => x.id === id);
  if (!s) return false;
  patch(id, enabled ? { enabled, nextAt: nextAfter(s.when, Date.now()) } : { enabled });
  return true;
}

function fileInHistory(name: string, run: AgentRun): void {
  const lines = [`**Working folder:** \`${run.folder}\``, ''];
  for (const s of run.steps) {
    if (s.kind === 'tool') lines.push(`- ${s.tool} ${JSON.stringify(s.args ?? {}).slice(0, 400)} — ${s.status === 'denied' ? 'refused' : s.status === 'failed' ? 'failed' : 'ok'}`);
    else if (s.kind === 'error') lines.push('', `_${s.text}_`);
    else if (s.kind === 'final' && s.text) lines.push('', s.text);
  }
  const model = [...run.steps].reverse().find(s => s.model)?.model;
  const messages = [
    { role: 'user', content: run.task },
    { role: 'assistant', content: lines.join('\n'), ...(model ? { meta: { model } } : {}) },
  ];
  const now = Date.now();
  getDb().prepare(`
    INSERT INTO playground_conversations (title, messages_json, model, system_prompt, created_at_ms, updated_at_ms)
    VALUES (?, ?, NULL, NULL, ?, ?)
  `).run(`Scheduled: ${name}`.slice(0, 80), JSON.stringify(messages), now, now);
}

/** The run each schedule has going, so the next tick can see it end. In memory, like the runs. */
const live = new Map<string, { run: AgentRun; name: string; startedAt: number }>();

const recipeOf = (id: string): Recipe => {
  const recipe = loadRecipes().find(r => r.id === id);
  if (!recipe) throw new Error('Its recipe was deleted');
  return recipe;
};

/** Every scheduled run starts here. Asking for cloud help, writes and commands wait for the person as always. */
function launch(s: Schedule, recipe: Recipe, task: string, port: number, now: number, o: { model?: string; followUp?: string; step?: number }): AgentRun {
  const run = launchRun(port, {
    task, folder: recipe.folder, mode: modeForPick(recipe.mode, o.model), maxSteps: recipe.maxSteps, allowWeb: recipe.allowWeb,
    skills: recipe.skills, extensions: recipe.extensions, cloudHelp: 'ask', model: o.model === ANY_CLOUD ? undefined : o.model, followUp: o.followUp,
  }, { scheduled: true, readPc: s.readPc, metStrangers: s.metStrangers });
  live.set(s.id, { run, name: s.steps ? `${s.name}: ${recipe.name}` : recipe.name, startedAt: now });
  patch(s.id, { runId: run.id, step: o.step, lastAt: now, lastStatus: 'running', lastMessage: undefined, question: undefined, askedBy: undefined });
  return run;
}

function startStep(s: Schedule, step: number, port: number, now: number, extra = ''): AgentRun {
  const { recipeId, values, note, model } = s.steps![step];
  const recipe = recipeOf(recipeId);
  const task = teamTask(fillPrompt(recipe.prompt, values), { note, own: s.reports?.[step], before: (s.before ?? []).slice(0, step), ask: s.ask });
  return launch(s, recipe, task + extra, port, now, { model, step });
}

/** Start a schedule's recipe, or a new round of its team, now. Throws with a plain message if it cannot. `ask`: what the person wrote to the team. */
export function fire(id: string, port: number, now = Date.now(), ask?: string): AgentRun {
  const s = loadSchedules().find(x => x.id === id);
  if (!s) throw new Error('Schedule not found');
  if (live.size > 0) throw new Error(live.has(id) ? 'This one is already running' : 'Another scheduled run is still going');
  if (s.steps) {
    if (!teamChat(id).length) say(id, ...chatOf(s));
    const round = { before: [], step: undefined, question: undefined, askedBy: undefined, ask, only: undefined };
    patch(id, round);
    const run = startStep({ ...s, ...round }, 0, port, now);
    say(id, ask ? { who: 'you', text: ask } : { who: 'app', text: 'Started.' });
    return run;
  }
  const recipe = recipeOf(s.recipeId);
  return launch(s, recipe, fillPrompt(recipe.prompt, s.values), port, now, { model: s.model });
}

/** The person answers the bot that asked, and the team goes on from there. */
export function answerTeam(id: string, answer: string, port: number, now = Date.now()): AgentRun {
  const s = loadSchedules().find(x => x.id === id);
  if (!s) throw new Error('Schedule not found');
  if (!s.steps || !s.question || s.step === undefined) throw new Error('This team is not asking anything');
  if (live.size > 0) throw new Error('Another scheduled run is still going');
  const { recipeId, model } = s.steps[s.step];
  // After a restart the run that asked is gone: its bot starts again, with the answer.
  const run = s.askedBy && getRun(s.askedBy)
    ? launch(s, recipeOf(recipeId), answer, port, now, { model, followUp: s.askedBy, step: s.step })
    : startStep(s, s.step, port, now, `\n\nYou asked before: ${s.question}\nThe answer: ${answer}`);
  say(id, { who: 'you', text: answer });
  return run;
}

/** The person writes in the team's chat: the answer a bot waits for, a job for one bot (`step`), or a new round for all of them. */
export function talkToTeam(id: string, text: string, step: number | undefined, port: number, now = Date.now()): AgentRun {
  const s = loadSchedules().find(x => x.id === id);
  if (!s?.steps) throw new Error('Team not found');
  if (live.has(id)) throw new Error('The team is still working. Stop it first, or wait until it is done');
  if (s.question && (step === undefined || step === s.step)) return answerTeam(id, text, port, now);
  if (step === undefined) return fire(id, port, now, text);
  if (!s.steps[step]) throw new Error('This team has no such bot');
  if (live.size > 0) throw new Error('Another scheduled run is still going');
  if (!teamChat(id).length) say(id, ...chatOf(s));
  const one = { question: undefined, askedBy: undefined, ask: text, only: true };
  patch(id, one);
  const run = startStep({ ...s, ...one }, step, port, now);
  say(id, { who: 'you', text, name: loadRecipes().find(r => r.id === s.steps![step].recipeId)?.name });
  return run;
}

export interface TeamNews { title: string; body: string }
const newsListeners = new Set<(n: TeamNews) => void>();
/** Hear when a team asks something, finishes or stops. The report itself stays out: it may be private. */
export function onTeamNews(fn: (n: TeamNews) => void): () => void {
  newsListeners.add(fn);
  return () => { newsListeners.delete(fn); };
}
function tell(title: string, body: string): void {
  for (const fn of newsListeners) {
    try { fn({ title, body }); } catch (e) { console.error('[schedules] notice failed:', e); }
  }
}

/** Whether this run is one of a team's bots, so its approval is shown with the teams. */
export const isTeamRun = (runId: string): boolean => loadSchedules().some(s => !!s.steps && s.runId === runId);

/** A bot of a team is done: ask, stop, or hand over to the next one. */
function nextStep(s: Schedule, run: AgentRun, port: number, now: number): void {
  const step = s.step ?? 0;
  const name = loadRecipes().find(r => r.id === s.steps![step].recipeId)?.name ?? 'A deleted recipe';
  const over = { runId: undefined, step: undefined };
  if (run.status !== 'done') {
    patch(s.id, { ...over, lastStatus: run.status, lastMessage: `${name} did not finish` });
    const why = [...run.steps].reverse().find(x => x.kind === 'error')?.text;
    say(s.id, { who: 'app', text: run.status === 'stopped' ? `${name} was stopped.` : `${name} did not finish.${why ? ` ${why}` : ''}` });
    if (run.status !== 'stopped') tell(`${s.name} stopped`, `${name} did not finish.`);
    return;
  }
  const said = [...run.steps].reverse().find(x => x.kind === 'final')?.text ?? '';
  const report = said.slice(0, MAX_REPORT);
  const holds = { readPc: s.readPc || hasReadPc(run) || undefined, metStrangers: s.metStrangers || metStrangers(run) || undefined };
  say(s.id, { who: 'bot', name, text: report.replace(/^\W*QUESTION:\s*/im, ''), model: run.answeredBy, files: run.changed ?? [], web: webUse(run) });
  const question = questionIn(said);
  if (question) {
    patch(s.id, { ...holds, runId: undefined, lastStatus: 'asking', question, askedBy: run.id });
    return tell(`${s.name} has a question`, question.slice(0, 200));
  }
  const reports = s.steps!.map((_, i) => (i === step ? report : s.reports?.[i] ?? ''));
  const before = [...(s.before ?? [])];
  if (step <= before.length) before[step] = { name, report, files: run.changed ?? [], web: webUse(run) };
  const told = { ...holds, reports, before };
  if (s.only || step + 1 >= s.steps!.length) {
    patch(s.id, { ...told, ...over, lastStatus: 'done' });
    return tell(`${s.only ? name : s.name} is done`, 'Open Bots to read the reports.');
  }
  patch(s.id, told);
  try { startStep({ ...s, ...told }, step + 1, port, now); } catch (e) {
    const why = e instanceof Error ? e.message : String(e);
    patch(s.id, { ...over, lastStatus: 'error', lastMessage: why });
    say(s.id, { who: 'app', text: `The next bot could not start. ${why}` });
  }
}

/** One pass of the timer: file what finished, start what is due, report what was missed. */
export function tick(port: number, now = Date.now()): void {
  for (const [id, l] of live) {
    if (l.run.status === 'running' || l.run.status === 'waiting') {
      if (now - l.startedAt > MAX_RUN_MS) stopRun(l.run.id);
      continue;
    }
    live.delete(id);
    const s = loadSchedules().find(x => x.id === id);
    if (!s?.steps) fileInHistory(l.name, l.run); // a team keeps its reports in its own chat
    if (s?.steps) nextStep(s, l.run, port, now);
    else patch(id, { runId: undefined, lastStatus: l.run.status });
  }
  for (const s of loadSchedules()) {
    // Left over from before a restart: the run lived in memory and is gone.
    if (s.steps && s.runId && !live.has(s.id) && !getRun(s.runId)) say(s.id, { who: 'app', text: 'Tandemind was closed before the team finished.' });
    if (s.runId && !live.has(s.id) && !getRun(s.runId)) patch(s.id, { runId: undefined, step: undefined, lastStatus: 'interrupted', lastMessage: 'Tandemind was closed before it finished' });
    if (!s.enabled || s.nextAt > now) continue;
    if (now - s.nextAt > (s.steps ? TEAM_GRACE_MS : GRACE_MS)) {
      patch(s.id, { nextAt: nextAfter(s.when, now), lastStatus: 'missed', lastMessage: 'This PC was asleep, Tandemind was closed, or another scheduled run was still going' });
      continue;
    }
    if (live.size > 0) continue; // stays due and is retried until the grace period ends
    patch(s.id, { nextAt: nextAfter(s.when, now) });
    try { fire(s.id, port, now); } catch (e) {
      patch(s.id, { lastAt: now, lastStatus: 'error', lastMessage: e instanceof Error ? e.message : String(e) });
    }
  }
}

export function startSchedules(scheduler: Scheduler, port: number): () => void {
  return scheduler.every(TICK_MS, () => {
    try { tick(port); } catch (e) { console.error(`[schedules] ${e instanceof Error ? e.message : String(e)}`); }
  }, { name: 'recipe-schedules' });
}

export function resetSchedulesForTests(): void { live.clear(); }
