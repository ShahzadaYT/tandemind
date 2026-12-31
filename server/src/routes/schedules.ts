import { Router } from 'express';
import type { Response } from 'express';
import { z } from 'zod';
import { getRun } from '../services/agent.js';
import { modeForPick } from './agent.js';
import { extractParams, fillPrompt, loadRecipes } from '../services/recipes.js';
import { addSchedule, chatOf, fire, loadSchedules, MAX_SCHEDULES, removeSchedule, setScheduleEnabled, talkToTeam, updateTeam, type TeamStep } from '../services/schedules.js';

// /api/schedules: run a recipe on a timer. Dashboard session only.

export const schedulesRouter = Router();
const bad = (res: Response, status: number, message: string) => res.status(status).json({ error: { message } });

const time = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/);
const whenSchema = z.discriminatedUnion('every', [
  z.object({ every: z.literal('never') }).strict(),
  z.object({ every: z.literal('once'), at: z.string().regex(/^\d{4}-\d\d-\d\dT([01]\d|2[0-3]):[0-5]\d$/) }).strict(),
  z.object({ every: z.literal('hours'), hours: z.number().int().min(1).max(168) }).strict(),
  z.object({ every: z.literal('day'), time }).strict(),
  z.object({ every: z.literal('weekdays'), time }).strict(),
  z.object({ every: z.literal('month'), time, date: z.number().int().min(1).max(31) }).strict(),
  z.object({ every: z.literal('week'), time, day: z.number().int().min(0).max(6) }).strict(),
]);
const bot = {
  recipeId: z.string().max(100),
  values: z.record(z.string().max(100), z.string().max(4000)).optional(),
  model: z.string().trim().min(1).max(200).optional(),
};
const oneSchema = z.object({ ...bot, when: whenSchema }).strict();
const teamSchema = z.object({
  name: z.string().trim().min(1).max(60),
  steps: z.array(z.object({ ...bot, note: z.string().trim().max(1000).optional() }).strict()).min(1).max(6),
  when: whenSchema,
}).strict();

schedulesRouter.get('/', (_req, res) => {
  const recipes = loadRecipes();
  const nameOf = (id: string) => recipes.find(r => r.id === id)?.name ?? null;
  // The reports stay out: they can be long, this list is asked for often, and GET /:id/chat has them.
  res.json(loadSchedules().map(({ before: _b, reports: _r, ask: _a, ...s }) => ({
    ...s, recipe: nameOf(s.recipeId), ...(s.steps ? { steps: s.steps.map(t => ({ ...t, recipe: nameOf(t.recipeId) })) } : {}),
    waiting: !!s.runId && getRun(s.runId)?.status === 'waiting',
    ...(s.steps && s.runId ? { doing: [...(getRun(s.runId)?.steps ?? [])].reverse().find(x => x.kind === 'tool')?.tool ?? '' } : {}),
  })));
});

type NewSchedule = Parameters<typeof addSchedule>[0];
class Refused extends Error { constructor(public status: number, message: string) { super(message); } }
/** What the form or an MCP client sent, checked against the recipes. Throws with a plain message. */
export function checkSchedule(body: unknown): NewSchedule {
  const no = (status: number, message: string) => new Refused(status, message);
  const team = !!body && typeof body === 'object' && 'steps' in body;
  const p = (team ? teamSchema : oneSchema).safeParse(body ?? {});
  if (!p.success) throw no(400, team ? 'A name, 1 to 6 recipes and when it should run are needed' : 'Pick a recipe and when it should run');
  if (p.data.when.every === 'once' && !(new Date(p.data.when.at).getTime() > Date.now())) throw no(400, 'That date and time has already passed');
  const recipes = loadRecipes();
  const bots: TeamStep[] = [];
  for (const { recipeId, values = {}, ...rest } of 'steps' in p.data ? p.data.steps : [p.data]) {
    const recipe = recipes.find(r => r.id === recipeId);
    if (!recipe) throw no(404, 'Recipe not found');
    const { note, model } = rest as { note?: string; model?: string };
    try { fillPrompt(recipe.prompt, values); modeForPick(recipe.mode, model); } catch (e) { throw no(400, `${team ? `${recipe.name}: ` : ''}${(e as Error).message}`); }
    bots.push({ recipeId, values: Object.fromEntries(extractParams(recipe.prompt).map(k => [k, values[k]])), ...(note ? { note } : {}), ...(model ? { model } : {}) });
  }
  const { recipeId, values, model } = bots[0];
  return { recipeId, values, when: p.data.when, ...('steps' in p.data ? { name: p.data.name, steps: bots } : model ? { model } : {}) };
}

/** The same for a route: null when it was refused, and the answer is already given. */
function checked(body: unknown, res: Response): NewSchedule | null {
  try { return checkSchedule(body); } catch (e) {
    if (!(e instanceof Refused)) throw e;
    bad(res, e.status, e.message);
    return null;
  }
}

schedulesRouter.post('/', (req, res) => {
  const s = checked(req.body, res);
  if (!s) return;
  if (loadSchedules().length >= MAX_SCHEDULES) return bad(res, 400, `At most ${MAX_SCHEDULES} schedules`);
  res.status(201).json(addSchedule(s));
});

schedulesRouter.put('/:id', (req, res) => {
  if (!loadSchedules().some(s => s.id === String(req.params.id) && s.steps)) return bad(res, 404, 'Team not found');
  const s = checked(req.body, res);
  if (!s) return;
  if (!s.steps) return bad(res, 400, 'A name, 1 to 6 recipes and when it should run are needed');
  try { res.json(updateTeam(String(req.params.id), s)); } catch (e) { bad(res, 400, e instanceof Error ? e.message : String(e)); }
});

schedulesRouter.get('/:id/chat', (req, res) => {
  const s = loadSchedules().find(x => x.id === req.params.id);
  if (!s?.steps) return bad(res, 404, 'Team not found');
  res.json(chatOf(s));
});

schedulesRouter.post('/:id/chat', (req, res) => {
  const p = z.object({ text: z.string().trim().min(1).max(4000), step: z.number().int().min(0).max(5).optional() }).strict().safeParse(req.body ?? {});
  if (!p.success) return bad(res, 400, 'Type a message (at most 4000 characters)');
  if (!loadSchedules().some(s => s.id === String(req.params.id) && s.steps)) return bad(res, 404, 'Team not found');
  try {
    res.status(201).json(talkToTeam(String(req.params.id), p.data.text, p.data.step, req.socket.localPort!));
  } catch (e) {
    bad(res, 400, e instanceof Error ? e.message : String(e));
  }
});

schedulesRouter.post('/:id/enabled', (req, res) => {
  const p = z.object({ enabled: z.boolean() }).strict().safeParse(req.body ?? {});
  if (!p.success) return bad(res, 400, 'Invalid request');
  if (!setScheduleEnabled(String(req.params.id), p.data.enabled)) return bad(res, 404, 'Schedule not found');
  res.json({ success: true });
});

schedulesRouter.post('/:id/run', (req, res) => {
  if (!loadSchedules().some(s => s.id === String(req.params.id))) return bad(res, 404, 'Schedule not found');
  try {
    res.status(201).json(fire(String(req.params.id), req.socket.localPort!));
  } catch (e) {
    bad(res, 400, e instanceof Error ? e.message : String(e));
  }
});

schedulesRouter.delete('/:id', (req, res) => {
  if (!removeSchedule(String(req.params.id))) return bad(res, 404, 'Schedule not found');
  res.json({ success: true });
});
