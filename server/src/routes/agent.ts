import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Router } from 'express';
import type { Request, Response } from 'express';
import { z } from 'zod';
import { getDb, getUnifiedApiKey } from '../db/index.js';
import { defaultHubMode, pickLocalTarget, reviewCandidates } from '../services/hub-modes.js';
import { routePref } from '../services/route-pref.js';
import { engineState, lendCard, scanModelsCached } from '../services/engine.js';
import { recoverFolders } from '../services/agent-sandbox.js';
import { hubDataDir } from '../services/engine-install.js';
import { loadExtensions, openEnabledExtensions, slug, type AgentExtensions } from '../services/mcp-client.js';
import { deleteThread, listThreads, reviveStored, threadRuns } from '../services/agent-store.js';
import { localLook, type LookFn } from '../services/agent-review.js';
import { dropFiles, keptFile, publicResults } from '../services/agent-media.js';
import {
  AgentError, answerApproval, answerLesson, learnFrom, followResults, getRun, isLooking, judgeResult, lookAtResults, rateRun, refreshResults, undoRunChanges, hubChat, listRuns, startRun, stopRun, toolList, type ChatFn,
} from '../services/agent.js';

import { listAllowed, removeAllowed } from '../services/agent-allowed.js';

// /api/agent: start a run, poll it, approve or deny the pending step, stop.
// Mounted behind the dashboard session gate. The agent calls this same server's
// /v1/chat/completions, so it needs no other outside connection.

export const agentRouter = Router();
// A command that was running when the app last died left its folder open to low-trust programs.
try { recoverFolders(); } catch (e) { console.warn(`[agent] could not check for folders left open: ${e instanceof Error ? e.message : String(e)}`); }

// Tests replace the model with a scripted one.
let chatOverride: ChatFn | null = null;
let lookOverride: LookFn | null = null;
export function setAgentLookForTests(fn: LookFn | null): void { lookOverride = fn; }
export function setAgentChatForTests(fn: ChatFn | null): void { chatOverride = fn; }

export const startSchema = z.object({
  task: z.string().min(1).max(8000),
  folder: z.string().min(1).max(1000),
  model: z.string().max(200).optional(),
  mode: z.string().max(40).optional(),
  maxSteps: z.number().int().min(1).max(200).optional(),
  // Past maxSteps it goes on by itself while the work moves.
  keepGoing: z.boolean().optional(),
  allowWeb: z.boolean().optional(),
  // Id of the finished run this message replies to: same folder, same conversation.
  followUp: z.string().max(100).optional(),
  // When the chosen model hits a limit: ask to continue on a cloud model, do it, or neither.
  cloudHelp: z.enum(['ask', 'auto', 'off']).optional(),
  skills: z.array(z.string().max(60)).max(30).optional(),
  // Extension ids to use; omitted = every switched-on extension. A switched-off one is never used.
  extensions: z.array(z.string().max(80)).max(20).optional(),
  // Files attached to this message, uploaded before with /api/attachments/ingest?keep=1.
  files: z.array(z.object({ id: z.string().regex(/^[0-9a-f]{64}$/), name: z.string().min(1).max(255) }).strict()).max(10).optional(),
}).strict();
export type StartInput = z.infer<typeof startSchema>;

/** Start a run on this server's own endpoint. Shared by /api/agent and /api/recipes. */
/** Most of a cloud model's window stays unused: free ones count every token, and the next in line may hold less. */
const CLOUD_CONTEXT = 48_000;
function cloudContext(model: string | undefined): number | null {
  const row = model ? getDb().prepare('SELECT MAX(context_window) AS n FROM models WHERE model_id = ?').get(model) as { n: number | null } : null;
  return row?.n ? Math.min(row.n, CLOUD_CONTEXT) : null;
}

export const isLocalModel = (name: string) => pickLocalTarget(getDb(), name)?.modelId === name || scanModelsCached().some(m => m.id === name.replace(/^local\//, ''));

/** Picked instead of a model name: whichever cloud model answers. */
export const ANY_CLOUD = 'cloud';

/** The answer mode for a saved task whose model was picked by name: the pick decides, only Private is stronger. */
export function modeForPick(mode: string | undefined, model: string | undefined): string | undefined {
  if (!model || model === 'auto') return mode;
  if (model !== ANY_CLOUD && isLocalModel(model)) return 'private';
  if (mode === 'private') throw new AgentError('This recipe is set to Private, so it cannot use a cloud model. Pick a model on this PC, or change the recipe.');
  return 'cloud';
}

export function launchRun(port: number, input: StartInput, opts: { scheduled?: boolean; save?: boolean; readPc?: boolean; metStrangers?: boolean } = {}) {
  const base = `http://127.0.0.1:${port}`;
  // Said before the job starts: it could only fail at its first step.
  if (routePref() === 'local-only' && (input.mode === 'cloud' || (input.model && input.model !== 'auto' && !isLocalModel(input.model)))) {
    throw new AgentError('Local only is on, so cloud models are off. Change it under Models > Overview, or give this job to a model on this PC.');
  }
  const list = loadExtensions().filter(e => e.enabled && (!input.extensions || input.extensions.includes(e.id)));
  // Only touch the extension code when at least one is in play.
  // `tools`: only the extensions these tools belong to (asking after a render must not start all the others).
  const open = list.length > 0 ? (tools?: string[]): Promise<AgentExtensions> => openEnabledExtensions(tools ? list.filter(e => tools.some(t => t.startsWith(`ext_${slug(e.name)}_`))) : list) : undefined;
  const { extensions: _ids, ...rest } = input;
  const run = startRun(rest, chatOverride ?? hubChat(base, getUnifiedApiKey()), open && (() => open()), {
    ...opts, learn: !!opts.save && !opts.scheduled,
    cloudReady: () => reviewCandidates(getDb()).length > 0,
    routing: {
      privateOnly: () => routePref() === 'local-only',
      canSee: model => { const id = pickLocalTarget(getDb(), model)?.modelId; const e = engineState(); return !!(scanModelsCached().find(m => m.id === id)?.mmproj || (e.status === 'ready' && e.model?.id === id && e.model?.hasVision)); },
      contextTokens: cloudModel => {
        if (cloudModel) return cloudContext(cloudModel === 'auto' ? reviewCandidates(getDb())[0]?.id : cloudModel);
        const e = engineState(); return e.status === 'ready' ? e.context ?? null : null;
      },
      checkMode: () => { const m = defaultHubMode(); return m === 'draft-review' || m === 'cloud-review' ? m : null; },
    },
    isLocalModel,
  });
  // Lent for a minute: MythicFrame extends that while it renders and gives the card back when it is done.
  if (open && (lookOverride || !chatOverride)) {
    void followResults(run.id, open, async () => { if (engineState().status === 'ready') await lendCard(getDb(), 60); }, lookOverride ?? localLook(base, getUnifiedApiKey()))
      .catch(e => console.warn(`[agent] could not follow a render: ${e instanceof Error ? e.message : String(e)}`));
  }
  return run;
}

const bad = (res: Response, status: number, message: string) => res.status(status).json({ error: { message } });

agentRouter.get('/tools', (_req, res) => {
  res.json({ tools: toolList(true), approvalRequired: ['write_file', 'run_command'] });
});

agentRouter.get('/runs', (_req, res) => {
  res.json(listRuns().map(r => ({ id: r.id, task: r.task, status: r.status, createdAt: r.createdAt, folder: r.folder })));
});

agentRouter.post('/runs', (req: Request, res: Response) => {
  const parsed = startSchema.safeParse(req.body ?? {});
  if (!parsed.success) return bad(res, 400, 'Invalid agent request');
  try {
    const run = launchRun(req.socket.localPort!, parsed.data, { save: true });
    res.status(201).json(run);
  } catch (e) {
    if (e instanceof AgentError) return bad(res, 400, e.message);
    throw e;
  }
});

// Saved conversations: what the Agent page lists and reopens.
const live = new Map<string, ReturnType<typeof listRuns>[number]>();
const runsOf = (root: string) => {
  live.clear();
  for (const r of listRuns()) live.set(r.id, r);
  return threadRuns(root).map(r => live.get(r.id) ?? reviveStored(r));
};

agentRouter.get('/threads', (_req, res) => { 
  const waiting = new Set(listRuns().filter(r => r.status === 'waiting').map(r => r.root ?? r.id));
  res.json(listThreads().map(t => ({ ...t, waiting: waiting.has(t.id) })));
});

agentRouter.get('/threads/:root', (req, res) => {
  const runs = runsOf(String(req.params.root));
  if (runs.length === 0) return bad(res, 404, 'Conversation not found');
  res.json({ runs });
});

agentRouter.delete('/threads/:root', (req, res) => {
  const root = String(req.params.root);
  const runs = runsOf(root);
  if (runs.some(r => r.status === 'running' || r.status === 'waiting')) return bad(res, 409, 'The agent is still working in this conversation. Press Stop first.');
  if (!deleteThread(root)) return bad(res, 404, 'Conversation not found');
  dropFiles(runs.flatMap(r => [...(r.files?.map(f => f.id) ?? []), ...(r.seen ?? [])]));
  res.json({ success: true });
});

agentRouter.get('/runs/:id', (req, res) => {
  const run = getRun(String(req.params.id));
  if (!run) return bad(res, 404, 'Run not found');
  res.json(run);
});

// Photos and clips made for a message, and the files attached to it. The page never sends a path: it asks by run and
// number, or by the file's own id.
const sendMedia = (res: Response, file: string | undefined) => {
  if (!file || !fs.existsSync(file)) return bad(res, 404, 'That file is no longer on this PC');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Cache-Control', 'private, max-age=3600');
  // MythicFrame keeps its work in a folder that starts with a dot.
  res.sendFile(file, { dotfiles: 'allow', cacheControl: false });
};

agentRouter.get('/files/:id', (req, res) => { sendMedia(res, keptFile(String(req.params.id))?.path); });

agentRouter.get('/runs/:id/results', async (req, res) => {
  const id = String(req.params.id);
  if (!getRun(id)) return bad(res, 404, 'Run not found');
  // An extension that is closed right now is not an error: what is known is still shown.
  const run = await refreshResults(id, () => openEnabledExtensions()).catch(() => getRun(id));
  if (lookOverride || !chatOverride) lookAtResults(id, lookOverride ?? localLook(`http://127.0.0.1:${req.socket.localPort!}`, getUnifiedApiKey()));
  res.json({ results: publicResults(run?.results, isLooking) });
});

agentRouter.get('/runs/:id/results/:n/file', (req, res) => {
  const r = getRun(String(req.params.id))?.results?.[Number(req.params.n)];
  sendMedia(res, r?.state === 'done' ? r.path : undefined);
});

agentRouter.post('/runs/:id/results/:n/verdict', (req, res) => {
  const parsed = z.object({ verdict: z.enum(['used', 'changed']) }).strict().safeParse(req.body ?? {});
  if (!parsed.success) return bad(res, 400, 'Invalid answer');
  if (!judgeResult(String(req.params.id), Number(req.params.n), parsed.data.verdict)) return bad(res, 404, 'Result not found');
  res.json({ success: true });
});

agentRouter.post('/runs/:id/approve', (req, res) => {
  const parsed = z.object({ stepId: z.number().int(), approve: z.boolean(), unprotected: z.boolean().optional(), session: z.boolean().optional(), always: z.boolean().optional() }).strict().safeParse(req.body ?? {});
  if (!parsed.success) return bad(res, 400, 'Invalid approval');
  if (!getRun(String(req.params.id))) return bad(res, 404, 'Run not found');
  if (!answerApproval(String(req.params.id), parsed.data.stepId, parsed.data.approve, parsed.data.unprotected, parsed.data.session, parsed.data.always)) return bad(res, 409, 'Nothing is waiting for that approval');
  res.json({ success: true });
});

/** What may run without a question, for each folder. The person takes it back here. */
agentRouter.get('/allowed', (_req, res) => { res.json({ allowed: listAllowed() }); });
agentRouter.delete('/allowed/:id', (req, res) => removeAllowed(Number(req.params.id)) ? res.json({ success: true }) : bad(res, 404, 'That permission is already gone'));

agentRouter.post('/runs/:id/undo', async (req, res) => {
  if (!getRun(String(req.params.id))) return bad(res, 404, 'Run not found');
  try {
    res.json(await undoRunChanges(String(req.params.id)));
  } catch (e) {
    if (e instanceof AgentError) return bad(res, 409, e.message);
    throw e;
  }
});

agentRouter.post('/runs/:id/stop', (req, res) => {
  if (!getRun(String(req.params.id))) return bad(res, 404, 'Run not found');
  stopRun(String(req.params.id));
  res.json({ success: true });
});

// Live updates: the panel opens one stream instead of fetching the whole run every 700 ms. Each event is a
// step (id = step id), sent when it first appears and again whenever it changes; Last-Event-ID resumes from
// that step. A "status" event carries the run's status and ends the stream once the run has finished.
const FINAL = new Set(['done', 'stopped', 'limit', 'error']);
agentRouter.get('/runs/:id/events', (req, res) => {
  const id = String(req.params.id);
  if (!getRun(id)) return bad(res, 404, 'Run not found');
  res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache', connection: 'keep-alive' });
  const from = Number(req.headers['last-event-id']) || 0;
  const sent = new Map<number, string>();
  let lastStatus = '';
  const tick = () => {
    const run = getRun(id);
    if (!run) return end();
    for (const st of run.steps) {
      if (st.id < from) continue;
      const json = JSON.stringify(st);
      if (sent.get(st.id) !== json) { sent.set(st.id, json); res.write(`id: ${st.id}\nevent: step\ndata: ${json}\n\n`); }
    }
    const status = JSON.stringify({ status: run.status, modelCalls: run.modelCalls });
    if (status !== lastStatus) { lastStatus = status; res.write(`event: status\ndata: ${status}\n\n`); }
    if (FINAL.has(run.status)) end();
  };
  const timer = setInterval(tick, 300);
  const end = () => { clearInterval(timer); res.end(); };
  req.on('close', () => clearInterval(timer));
  tick();
});

// Ratings from the person on a finished answer or step. Kept as lines in a file in the app's data folder
// (ponytail: a file is enough until something needs to query it; then move it to a table).
const feedbackSchema = z.object({
  rating: z.enum(['up', 'down']),
  stepId: z.number().int().optional(),
  note: z.string().max(2000).optional(),
}).strict();
export const feedbackFile = () => path.join(!process.env.LOCALHUB_DATA_DIR && process.env.VITEST ? path.join(os.tmpdir(), 'localhub-vitest') : hubDataDir(), 'agent-feedback.jsonl');

// Write down what this job taught (asked for by the person), and the answer to what was written.
agentRouter.post('/runs/:id/learn', (req, res) => {
  const run = getRun(String(req.params.id));
  if (!run) return bad(res, 404, 'Run not found');
  if (run.status === 'running' || run.status === 'waiting') return bad(res, 409, 'The agent is still working on this.');
  if (run.lesson?.state !== 'thinking') void learnFrom(run.id, chatOverride ?? hubChat(`http://127.0.0.1:${req.socket.localPort!}`, getUnifiedApiKey()));
  res.status(202).json({ success: true });
});
agentRouter.post('/runs/:id/lesson', (req, res) => {
  const p = z.object({ save: z.boolean() }).strict().safeParse(req.body ?? {});
  if (!p.success) return bad(res, 400, 'Say whether to save it');
  const run = answerLesson(String(req.params.id), p.data.save);
  if (!run) return bad(res, 409, 'There is nothing to answer any more');
  res.json(run.lesson);
});

agentRouter.post('/runs/:id/feedback', (req, res) => {
  const parsed = feedbackSchema.safeParse(req.body ?? {});
  if (!parsed.success) return bad(res, 400, 'Invalid feedback');
  const run = getRun(String(req.params.id));
  if (!run) return bad(res, 404, 'Run not found');
  const file = feedbackFile();
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.appendFileSync(file, `${JSON.stringify({ at: Date.now(), runId: run.id, task: run.task, model: run.model ?? null, status: run.status, ...parsed.data })}\n`);
  if (parsed.data.stepId === undefined || run.steps.find(x => x.id === parsed.data.stepId)?.kind === 'final') rateRun(run, parsed.data.rating);
  res.status(201).json({ success: true });
});
