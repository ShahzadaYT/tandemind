import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { initDb } from '../../db/index.js';
import { answerApproval, answerLesson, findTools, learnFrom, startRun, type AgentRun, type ChatFn, type ChatReply } from '../../services/agent.js';
import { readLesson, worthLearning } from '../../services/agent-learn.js';
import { getSkill, listSkills, removeSkill, saveSkill, skillsPrompt } from '../../services/skills.js';
import { openEnabledExtensions, type AgentExtensions, type ExtensionConfig } from '../../services/mcp-client.js';

let dir: string; let home: string; const before = process.env.LOCALHUB_DATA_DIR;
beforeEach(() => {
  dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'learn-')));
  home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'learn-home-')));
  process.env.LOCALHUB_DATA_DIR = home;
  initDb(':memory:');
});
afterEach(() => {
  if (before === undefined) delete process.env.LOCALHUB_DATA_DIR; else process.env.LOCALHUB_DATA_DIR = before;
  for (const d of [dir, home]) fs.rmSync(d, { recursive: true, force: true });
});

const call = (name: string, args: Record<string, unknown>): ChatReply => ({ content: null, toolCalls: [{ name, args }], model: 'm' });
const say = (content: string): ChatReply => ({ content, toolCalls: [], model: 'm' });
const LESSON = { worth: true, name: 'Odd build', description: 'Use when a build needs the odd flag.', body: `When to use: the odd build.\n1. Run the build with --odd.\nTraps: without the flag it stops.\nHow to check: run it again.` };
async function until(ok: () => boolean) { for (let i = 0; i < 1000 && !ok(); i++) await new Promise(r => setTimeout(r, 10)); expect(ok()).toBe(true); }
async function finish(run: AgentRun) {
  await until(() => { const s = run.steps.find(x => x.status === 'pending'); if (s) answerApproval(run.id, s.id, true); return !['running', 'waiting'].includes(run.status); });
}
const hard: ChatReply[] = [
  call('list_folder', {}), call('run_command', { command: 'exit 1' }), call('write_file', { path: 'a.txt', content: 'x' }),
  call('run_command', { command: 'exit 2' }), call('read_file', { path: 'a.txt' }), call('run_command', { command: 'echo works' }), say('It works now.'),
];

describe('learning a skill from a job', () => {
  it('offers what a hard, proven job taught, and keeps it only when the person says so', async () => {
    let i = 0; const asked: any[] = [];
    const chat: ChatFn = async (m, tools, opts) => { if (tools.length) return hard[i++]!; asked.push({ m, opts }); return say(`Here:\n\`\`\`json\n${JSON.stringify(LESSON)}\n\`\`\``); };
    const run = startRun({ task: 'build it', folder: dir }, chat, undefined, { learn: true });
    await finish(run);
    await until(() => run.lesson?.state === 'offered');
    expect(asked[0].opts.mode).toBe('private'); // the files of the job never go out for this
    expect(JSON.stringify(asked[0].m)).toContain('exit 2');
    expect(listSkills()).toHaveLength(0);
    expect(answerLesson(run.id, true)!.lesson!.state).toBe('saved');
    expect(answerLesson(run.id, true)).toBeUndefined();
    expect(getSkill('odd-build')!.body).toContain('--odd');
    expect(listSkills()[0]).toMatchObject({ enabled: true, description: LESSON.description });
  });
  it('an easy job teaches nothing and costs no extra call', async () => {
    let n = 0;
    const run = startRun({ task: 't', folder: dir }, async () => (n++ ? say('done') : call('list_folder', {})), undefined, { learn: true });
    await finish(run);
    expect(worthLearning(run)).toBe(false);
    expect(run.lesson).toBeUndefined();
    expect(n).toBe(2);
  });
  it('a failing or useless answer of the model ends in "nothing"', async () => {
    const run = startRun({ task: 't', folder: dir }, async () => say('done'));
    await finish(run);
    expect((await learnFrom(run.id, async () => { throw new Error('no model'); }))!.lesson).toMatchObject({ state: 'nothing', why: 'no model' });
    expect((await learnFrom(run.id, async () => say('{"worth": false}')))!.lesson!.state).toBe('nothing');
  });
  it('drops an answer with a key in it, without text, or that is not JSON', () => {
    expect(readLesson('no')).toBeNull();
    expect(readLesson(JSON.stringify({ ...LESSON, body: 'short' }))).toBeNull();
    expect(readLesson(JSON.stringify({ ...LESSON, body: `${LESSON.body}\nUse sk-ant-api03-${'a1B2'.repeat(12)}` }))).toBeNull();
  });
  it('improves an existing skill: same name, helper files kept, old text beside it', () => {
    const first = saveSkill(LESSON);
    const found = readLesson(JSON.stringify({ ...LESSON, name: 'odd BUILD', body: `${LESSON.body}\nNew trap: the cache.` }), listSkills())!;
    expect(found.replaces).toBe(first.id);
    saveSkill(found);
    expect(listSkills()).toHaveLength(1);
    expect(getSkill(first.id)!.body).toContain('New trap');
    expect(fs.readFileSync(path.join(home, 'skills', first.id, 'SKILL.old.md'), 'utf8')).not.toContain('New trap');
    expect(saveSkill({ ...LESSON }).id).toBe('odd-build-2');
    removeSkill(first.id);
  });
});

describe('which skills go into the prompt', () => {
  const doc = (id: string, description: string, size = 5000) => ({ id, name: id, description, enabled: true, files: 1, bytes: size, fileList: ['SKILL.md'], body: `BODY-${id} ${'x'.repeat(size)}` });
  it('all of a few', () => {
    const p = skillsPrompt([doc('video', 'cut videos'), doc('invoice', 'write invoices')], 'hello');
    expect(p).toContain('BODY-video'); expect(p).toContain('BODY-invoice'); expect(p).not.toContain('More skills');
  });
  it('of many, those that fit; the others by name, and they can be opened', () => {
    const p = skillsPrompt([doc('video', 'cut videos'), doc('invoice', 'write invoices for customers'), doc('garden', 'plan a garden')], 'Please write the invoices');
    expect(p).toContain('BODY-invoice'); expect(p).not.toContain('BODY-video');
    expect(p).toContain('- video: cut videos'); expect(p).toContain('- garden: plan a garden');
  });
});

describe('extensions', () => {
  const many = (n: number, size: number) => Array.from({ length: n }, (_, i) => ({ name: `ext_big_tool_${i}`, server: 'Big', description: i === 7 ? 'Create a calendar event' : `Thing number ${i} ${'pad '.repeat(size)}`, inputSchema: { type: 'object', properties: { title: { type: 'string' } }, required: ['title'] } }));
  const exts = (tools: AgentExtensions['tools'], ran: unknown[]): AgentExtensions => ({ tools, errors: [], call: async (name: string, args: unknown) => { ran.push([name, args]); return 'made it'; }, close: () => {} }) as unknown as AgentExtensions;

  it('with very many tools the model searches, and the person is still asked about the real one', async () => {
    const ran: unknown[] = []; let i = 0; let names: string[] = []; const seen: any[] = [];
    const replies = [call('find_tool', { query: 'calendar event' }), call('use_tool', { name: 'ext_big_tool_7', arguments: {} }), call('use_tool', { name: 'ext_big_tool_7', arguments: { title: 'Lunch' } }), say('done')];
    const run = startRun({ task: 't', folder: dir }, async (m, t: any[]) => { names = t.map(x => x.function.name); seen.push(structuredClone(m)); return replies[i++]!; }, async () => exts(many(90, 80), ran));
    await until(() => run.status === 'waiting');
    expect(run.steps.find(s => s.status === 'pending')).toMatchObject({ tool: 'ext_big_tool_7', args: { title: 'Lunch' } });
    await finish(run);
    expect(ran).toEqual([['ext_big_tool_7', { title: 'Lunch' }]]);
    expect(names).toContain('find_tool'); expect(names.some(n => n.startsWith('ext_'))).toBe(false);
    expect(JSON.stringify(seen[1])).toContain('Create a calendar event');
    expect(JSON.stringify(seen[2].at(-1))).toMatch(/title/); // the missing argument is named, nothing ran
    expect(seen[2].at(-2).tool_calls[0].function.name).toBe('use_tool');
  });
  it('a few tools stay directly visible', async () => {
    let names: string[] = [];
    const run = startRun({ task: 't', folder: dir }, async (_m, t: any[]) => { names = t.map(x => x.function.name); return say('done'); }, async () => exts(many(9, 2), []));
    await finish(run);
    expect(names).toContain('ext_big_tool_7'); expect(names).not.toContain('find_tool');
  });
  it('the search says so when nothing fits', () => {
    expect(findTools(many(9, 2) as any, 'calendar')).toMatch(/^ext_big_tool_7: Create a calendar event\narguments: /);
    expect(findTools(many(9, 2) as any, 'zebra')).toContain('Extensions: Big');
  });

  /** A small extension over HTTP that forgets its sessions when it is "restarted" and may answer slowly. */
  async function server(delay = 0) {
    let epoch = 1; const calls: string[] = [];
    const s = http.createServer((req, res) => {
      let body = ''; req.on('data', d => (body += d)); req.on('end', () => setTimeout(() => {
        const m = JSON.parse(body || '{}');
        if (m.method !== 'initialize' && req.headers['mcp-session-id'] !== `s${epoch}`) { res.writeHead(404); return res.end('no such session'); }
        if (m.id === undefined) { res.writeHead(202); return res.end(); }
        if (m.method === 'tools/call') calls.push(m.params.name);
        const result = m.method === 'initialize' ? { protocolVersion: '2025-03-26' } : m.method === 'tools/list' ? { tools: [{ name: 'ping', description: 'p', inputSchema: { type: 'object' } }] } : { content: [{ type: 'text', text: 'pong' }] };
        res.writeHead(200, { 'content-type': 'application/json', 'mcp-session-id': `s${epoch}` });
        res.end(JSON.stringify({ jsonrpc: '2.0', id: m.id, result }));
      }, delay));
    });
    await new Promise<void>(r => s.listen(0, '127.0.0.1', r));
    const cfg = (name: string): ExtensionConfig => ({ id: name, name, transport: 'http', url: `http://127.0.0.1:${(s.address() as any).port}/mcp`, enabled: true });
    return { cfg, calls, restart: () => { epoch++; }, close: () => s.close() };
  }
  it('goes on after an extension was restarted, and the call runs once', async () => {
    const s = await server();
    const e = await openEnabledExtensions([s.cfg('one')]);
    expect(await e.call('ext_one_ping', {}, new AbortController().signal)).toBe('pong');
    s.restart();
    expect(await e.call('ext_one_ping', {}, new AbortController().signal)).toBe('pong');
    expect(s.calls).toHaveLength(2);
    s.close();
    e.close();
  });
  it('opens all of them at the same time, and one that is missing does not stop the others', async () => {
    const s = await server(150);
    const t = Date.now();
    const e = await openEnabledExtensions([s.cfg('a'), s.cfg('b'), s.cfg('c'), s.cfg('d'), { ...s.cfg('gone'), url: 'http://127.0.0.1:9/mcp' }]);
    expect(e.tools.map(x => x.name)).toEqual(['ext_a_ping', 'ext_b_ping', 'ext_c_ping', 'ext_d_ping']);
    expect(e.errors).toHaveLength(1);
    expect(Date.now() - t).toBeLessThan(1500); // one after another: 4 × 3 × 150 ms
    e.close(); s.close();
  });
});
