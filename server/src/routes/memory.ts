import { Router } from 'express';
import type { Response } from 'express';
import { z } from 'zod';
import { getDb, getSetting, setSetting } from '../db/index.js';
import { MAX_NOTEBOOK, deleteNotebook, listNotebooks, readNotebook, writeNotebook } from '../services/agent-notebook.js';
import { MEMORY_KINDS, forget, listMemories, memoryBlock, remember, updateMemory, type MemoryKind } from '../services/memory.js';

// /api/memory: what Tandemind keeps between chats (see services/memory.ts). Dashboard session only.

export const memoryRouter = Router();
const bad = (res: Response, status: number, message: string) => res.status(status).json({ error: { message } });
const kinds = z.enum(MEMORY_KINDS as [MemoryKind, ...MemoryKind[]]);

memoryRouter.get('/', (_req, res) => { res.json({ on: getSetting('hub_memory') !== 'off', memories: listMemories(getDb()) }); });

/** The person writes it down, so it counts at once. */
memoryRouter.post('/', (req, res) => {
  const p = z.object({ text: z.string().min(1).max(2000), kind: kinds.default('fact') }).strict().safeParse(req.body ?? {});
  if (!p.success) return bad(res, 400, 'Write what to remember');
  const r = remember(getDb(), { ...p.data, confirmed: true, evidence: p.data.kind === 'built' ? 'you said so' : undefined, source: 'you' });
  if (!r.saved) return bad(res, 400, r.reason!);
  res.status(201).json(r.memory);
});

memoryRouter.put('/on', (req, res) => {
  const p = z.object({ on: z.boolean() }).strict().safeParse(req.body ?? {});
  if (!p.success) return bad(res, 400, 'on must be true or false');
  setSetting('hub_memory', p.data.on ? 'on' : 'off');
  res.json(p.data);
});

/** The lines that belong with a question. `local`: it is certain that a model on this PC answers. */
memoryRouter.post('/context', (req, res) => {
  const p = z.object({ query: z.string().max(20_000), local: z.boolean().default(false) }).strict().safeParse(req.body ?? {});
  if (!p.success) return bad(res, 400, 'query is required');
  res.json({ text: memoryBlock(getDb(), { query: p.data.query, cloud: !p.data.local }) });
});

/** Tandemind's own files about the folders it worked in. The person may read, change and delete them. */
memoryRouter.get('/files', (_req, res) => { res.json({ files: listNotebooks() }); });
memoryRouter.put('/files/:id', (req, res) => {
  const p = z.object({ text: z.string().min(1).max(MAX_NOTEBOOK) }).strict().safeParse(req.body ?? {});
  if (!p.success) return bad(res, 400, 'The file is empty or too long');
  if (readNotebook(req.params.id) === null) return bad(res, 404, 'That file is gone');
  writeNotebook(req.params.id, p.data.text);
  res.json({ success: true });
});
memoryRouter.delete('/files/:id', (req, res) => deleteNotebook(req.params.id) ? res.json({ success: true }) : bad(res, 404, 'That file is gone'));

memoryRouter.patch('/:id', (req, res) => {
  const p = z.object({ text: z.string().min(1).max(2000), status: z.literal('active'), pinned: z.boolean() }).partial().strict().safeParse(req.body ?? {});
  if (!p.success) return bad(res, 400, 'Nothing to change');
  const m = updateMemory(getDb(), Number(req.params.id), p.data);
  return m ? res.json(m) : bad(res, 404, 'That memory is gone');
});

memoryRouter.delete('/:id', (req, res) => forget(getDb(), Number(req.params.id)) ? res.json({ success: true }) : bad(res, 404, 'That memory is gone'));
