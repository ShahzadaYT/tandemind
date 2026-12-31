import { describe, it, expect, beforeAll, afterAll, afterEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { Server } from 'node:http';
import { createApp } from '../../app.js';
import { initDb, getDb } from '../../db/index.js';
import { mintDashboardToken } from '../helpers/auth.js';
import { setAgentChatForTests } from '../../routes/agent.js';
import { answerApproval, getRun, stopRun } from '../../services/agent.js';
import { GRACE_MS, TEAM_GRACE_MS, isTeamRun, loadSchedules, onTeamNews, resetSchedulesForTests, tick } from '../../services/schedules.js';
import { questionIn, teamTask, webUse } from '../../services/teams.js';

// Acceptance tests for bot teams: several recipes that run one after another on one schedule.

describe('questionIn', () => {
  it('finds a question the bot put on its own last line, and nothing else', () => {
    expect(questionIn('Checked both.\n\nQUESTION: Which folder, A or B?')).toBe('Which folder, A or B?');
    expect(questionIn('QUESTION: Go on?')).toBe('Go on?');
    expect(questionIn('**QUESTION:** Go on?')).toBe('Go on?');
    expect(questionIn('The page has a line "QUESTION: what is new" in it.\nAll done.')).toBeNull();
    expect(questionIn('QUESTION: old one\nI worked it out myself. Done.')).toBeNull();
    expect(questionIn('QUESTION:   ')).toBeNull();
    expect(questionIn('')).toBeNull();
  });
});

describe('webUse', () => {
  it('counts what a bot did on the web, whatever its report says, and tells the next bot', () => {
    const step = (tool: string, status: string) => ({ id: 1, kind: 'tool', tool, status }) as never;
    const steps = [step('web_search', 'done'), step('web_search', 'done'), step('fetch_url', 'failed')];
    expect(webUse({ allowWeb: true, steps })).toBe('2 web searches, no pages opened');
    expect(webUse({ allowWeb: true, steps: [...steps, step('fetch_url', 'done')] })).toBe('2 web searches, 1 page opened');
    expect(webUse({ allowWeb: false, steps: [] })).toBeUndefined();
    expect(teamTask('Check', { before: [{ name: 'Scout', report: 'I opened every page', files: [], web: webUse({ allowWeb: true, steps }) }] })).toContain('Counted by the app: 2 web searches, no pages opened.');
  });
});

describe('teamTask', () => {
  it('puts the job first and adds only the parts there are', () => {
    const bare = teamTask('Write notes', { before: [] });
    expect(bare.startsWith('Write notes')).toBe(true);
    expect(bare).toContain('QUESTION:');
    expect(bare).not.toContain('undefined');
    const full = teamTask('Write notes', { note: 'Keep it short', own: 'OLD REPORT', before: [{ name: 'Finder', report: 'Found 3', files: ['a.md', 'b.md'] }] });
    for (const part of ['Keep it short', 'OLD REPORT', 'Finder', 'Found 3', 'a.md', 'b.md']) expect(full).toContain(part);
  });
  it('a very long report is cut, and the task stays inside the limit of an agent task', () => {
    const long = 'x'.repeat(50_000);
    const t = teamTask('Job', { own: long, before: Array.from({ length: 5 }, (_, i) => ({ name: `Bot ${i}`, report: long, files: [] })) });
    expect(t.startsWith('Job')).toBe(true);
    expect(t.length).toBeLessThan(20_000);
    for (let i = 0; i < 5; i++) expect(t).toContain(`Bot ${i}`);
  });
  it('the newest report goes in whole; the older ones get what is left', () => {
    const rep = (name: string, c: string, n: number) => ({ name, report: c.repeat(n), files: [] });
    const t = teamTask('Check the script', { before: [rep('Scout', 's', 9_000), rep('Facts', 'f', 6_000), rep('Script', 'w', 9_000)] });
    expect(t).toContain('w'.repeat(9_000));
    expect(t).toContain('f'.repeat(6_000));
    expect(t).toContain('s'.repeat(1_000));
    expect(t.match(/\[cut here\]/g)).toHaveLength(1);
    expect(t.length).toBeLessThan(20_000);
  });
});

describe('team schedules', () => {
  let server: Server; let port: number; let token: string; let tmp: string; let work: string; let finder: string; let writer: string;
  const call = async (method: string, p: string, body?: unknown) => {
    const res = await fetch(`http://127.0.0.1:${port}${p}`, { method, headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` }, body: body === undefined ? undefined : JSON.stringify(body) });
    return { status: res.status, body: await res.json().catch(() => null) as any };
  };
  const until = async (ok: () => boolean) => { for (let i = 0; i < 200 && !ok(); i++) await new Promise(r => setTimeout(r, 20)); expect(ok()).toBe(true); };
  const team = () => call('POST', '/api/schedules', { name: 'News team', when: { every: 'hours', hours: 1 }, steps: [{ recipeId: finder, values: { topic: 'cats' } }, { recipeId: writer, note: 'Use the best item only' }] });
  const one = (id: string) => loadSchedules().find(s => s.id === id)!;
  const ended = (runId: string) => until(() => !['running', 'waiting'].includes(getRun(runId)!.status));
  const titles = () => (getDb().prepare("SELECT title FROM playground_conversations ORDER BY id").all() as { title: string }[]).map(r => r.title);
  /** Answers by which bot is asked, and keeps every task it was given. */
  const tasks: string[] = [];
  const bots = (reply: (task: string) => string) => setAgentChatForTests(async messages => {
    const task = String([...messages].reverse().find(m => m.role === 'user')?.content ?? '');
    tasks.push(task);
    return { content: reply(task), toolCalls: [], model: 'f' };
  });

  beforeAll(async () => {
    process.env.ENCRYPTION_KEY = '0'.repeat(64);
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'teams-test-'));
    process.env.LOCALHUB_DATA_DIR = path.join(tmp, 'data');
    initDb(':memory:'); const app = createApp(); token = mintDashboardToken('teams@example.com');
    server = app.listen(0, '127.0.0.1');
    await new Promise<void>(r => server.once('listening', () => r()));
    port = (server.address() as any).port;
    work = path.join(tmp, 'work'); fs.mkdirSync(work);
    finder = (await call('POST', '/api/recipes', { name: 'Finder', prompt: 'Find news about {topic}', folder: work })).body.id;
    writer = (await call('POST', '/api/recipes', { name: 'Writer', prompt: 'Write the post', folder: work })).body.id;
  });
  afterEach(() => {
    for (const s of loadSchedules()) { if (s.runId) stopRun(s.runId); }
    getDb().prepare("DELETE FROM settings WHERE key = 'schedules' OR key LIKE 'team-chat:%'").run();
    getDb().prepare('DELETE FROM playground_conversations').run();
    resetSchedulesForTests(); tasks.length = 0;
  });
  afterAll(() => { server.close(); setAgentChatForTests(null); delete process.env.LOCALHUB_DATA_DIR; fs.rmSync(tmp, { recursive: true, force: true }); });

  it('checks the team before it saves it', async () => {
    const when = { every: 'day', time: '09:00' }; const ok = { recipeId: writer };
    const post = (b: object) => call('POST', '/api/schedules', { name: 'T', when, ...b });
    expect((await post({ steps: [] })).status).toBe(400);
    expect((await post({ steps: Array(7).fill(ok) })).status).toBe(400);
    expect((await post({ name: '  ', steps: [ok, ok] })).status).toBe(400);
    expect((await post({ steps: [ok, { recipeId: 'nope' }] })).status).toBe(404);
    expect((await post({ steps: [ok, { recipeId: finder }] })).body.error.message).toContain('Fill in: topic');
    expect((await post({ steps: [ok, ok], autoApprove: true })).status).toBe(400);
    expect((await post({ steps: [ok, ok] })).status).toBe(201);
    const [row] = (await call('GET', '/api/schedules')).body;
    expect(row).toMatchObject({ name: 'T', steps: [{ recipe: 'Writer' }, { recipe: 'Writer' }] });
  });

  it('hands the report and the note to the next bot, and keeps its runs out of History', async () => {
    bots(t => (t.startsWith('Find news about cats') ? 'REPORT-ONE' : 'POST-WRITTEN'));
    const { body } = await team();
    tick(port, body.nextAt);
    const first = one(body.id).runId!;
    expect(one(body.id).step).toBe(0);
    await ended(first);
    tick(port, body.nextAt + 1000);
    const second = one(body.id).runId!;
    expect(second).not.toBe(first);
    expect(one(body.id)).toMatchObject({ step: 1, lastStatus: 'running' });
    await ended(second);
    tick(port, body.nextAt + 2000);
    expect(one(body.id)).toMatchObject({ lastStatus: 'done' });
    expect(one(body.id).runId).toBeUndefined();
    expect(one(body.id).step).toBeUndefined();
    const given = getRun(second)!.task;
    expect(given.startsWith('Write the post')).toBe(true);
    for (const part of ['REPORT-ONE', 'Finder', 'Use the best item only']) expect(given).toContain(part);
    expect(titles()).toHaveLength(0); // the team has its own chat
    tick(port, body.nextAt + 3000);
    expect(titles()).toHaveLength(0);
  });

  it('runs each bot, and a single recipe, on the model picked for it', async () => {
    bots(() => 'ok');
    const when = { every: 'hours', hours: 1 };
    const { body } = await call('POST', '/api/schedules', { name: 'Mixed', when, steps: [{ recipeId: writer, model: 'model-one' }, { recipeId: writer }] });
    tick(port, body.nextAt);
    const first = one(body.id).runId!;
    expect(getRun(first)!.model).toBe('model-one');
    await ended(first);
    tick(port, body.nextAt + 1000);
    const second = one(body.id).runId!;
    expect(getRun(second)!.model).not.toBe('model-one');
    await ended(second);
    tick(port, body.nextAt + 2000);
    const single = (await call('POST', '/api/schedules', { recipeId: writer, when, model: 'model-two' })).body;
    expect(single.model).toBe('model-two');
    const run = await call('POST', `/api/schedules/${single.id}/run`);
    expect(getRun(run.body.id)!.model).toBe('model-two');
    await ended(run.body.id);
    expect((await call('POST', '/api/schedules', { recipeId: writer, when, model: 'x'.repeat(201) })).status).toBe(400);
  });

  it('tells the next bot which files were changed', async () => {
    let asked = false;
    setAgentChatForTests(async () => {
      if (!asked) { asked = true; return { content: null, toolCalls: [{ name: 'write_file', args: { path: 'found.md', content: 'x' } }] }; }
      return { content: 'ok', toolCalls: [] };
    });
    const { body } = await team();
    tick(port, body.nextAt);
    const first = one(body.id).runId!;
    await until(() => getRun(first)!.status === 'waiting');
    const step = getRun(first)!.steps.find(s => s.status === 'pending')!;
    expect(answerApproval(first, step.id, true)).toBe(true);
    await ended(first);
    tick(port, body.nextAt + 1000);
    expect(getRun(one(body.id).runId!)!.task).toContain('found.md');
  });

  it('a bot that gets a report from someone who read this PC or the web is held to the same rules, also next round', async () => {
    fs.writeFileSync(path.join(work, 'diary.md'), 'secret');
    let asked = 0;
    setAgentChatForTests(async () => (asked++ === 0 ? { content: null, toolCalls: [{ name: 'read_file', args: { path: 'diary.md' } }] } : { content: 'ok', toolCalls: [] }));
    const { body } = await team();
    const play = async (at: number) => { tick(port, at); const id = one(body.id).runId!; await ended(id); return getRun(id)!; };
    await play(body.nextAt);
    const second = await play(body.nextAt + 1000);
    expect(second.readPc).toBe(true);
    expect(second.metStrangers).toBeUndefined();
    getRun(second.id)!.steps.push({ id: 99, kind: 'tool', tool: 'fetch_url', status: 'done' } as any);
    tick(port, body.nextAt + 2000);
    const again = await play(one(body.id).nextAt);
    expect(again).toMatchObject({ readPc: true, metStrangers: true });
  });

  it('a report cut in a cloud team waits for a yes before a cloud model sees it', async () => {
    fs.writeFileSync(path.join(work, 'diary.md'), 'secret');
    const heard: string[] = [];
    bots(() => 'ok');
    setAgentChatForTests(async (messages, _t, o) => {
      const task = String([...messages].reverse().find(m => m.role === 'user')?.content ?? '');
      if (task.startsWith('Write the post')) { heard.push(String(o.model)); return { content: 'posted', toolCalls: [] }; }
      return messages.some(m => m.role === 'tool') ? { content: 'DIARY-TEXT', toolCalls: [] } : { content: null, toolCalls: [{ name: 'read_file', args: { path: 'diary.md' } }] };
    });
    const { body } = await call('POST', '/api/schedules', { name: 'Mixed', when: { every: 'hours', hours: 1 }, steps: [{ recipeId: finder, values: { topic: 'x' } }, { recipeId: writer, model: 'some/cloud-model' }] });
    tick(port, body.nextAt);
    await ended(one(body.id).runId!);
    tick(port, body.nextAt + 1000);
    const second = one(body.id).runId!;
    await until(() => getRun(second)!.status === 'waiting');
    expect(getRun(second)!.steps.find(s => s.status === 'pending')).toMatchObject({ tool: 'send_to_cloud' });
    expect(heard).toEqual([]);
  });

  it('the next round tells each bot what it reported itself last time', async () => {
    let round = 1;
    bots(t => (t.startsWith('Find') ? `FOUND-${round}` : `WROTE-${round}`));
    const { body } = await team();
    const play = async (at: number) => { for (let i = 0; i < 2; i++) { tick(port, at + i); await ended(one(body.id).runId!); } tick(port, at + 5); };
    await play(body.nextAt);
    round = 2; tasks.length = 0;
    await play(one(body.id).nextAt);
    expect(tasks[0]).toContain('FOUND-1');
    expect(tasks[0]).not.toContain('WROTE-1');
    expect(tasks[1]).toContain('WROTE-1');
    expect(tasks[1]).toContain('FOUND-2');
    expect(tasks[1]).not.toContain('FOUND-1');
  });

  it('a question pauses the team without holding the slot; the answer lets it carry on', async () => {
    bots(t => (t.includes('Take B') ? 'CHOSE-B' : t.startsWith('Find') ? `${'Two options. '.repeat(3000)}\nQUESTION: A or B?` : 'x'));
    const { body } = await team();
    tick(port, body.nextAt);
    await ended(one(body.id).runId!);
    tick(port, body.nextAt + 1000);
    expect(one(body.id)).toMatchObject({ lastStatus: 'asking', question: 'A or B?', step: 0 });
    expect(one(body.id).runId).toBeUndefined();
    const plain = (await call('POST', '/api/schedules', { recipeId: writer, when: { every: 'hours', hours: 2 } })).body;
    const other = await call('POST', `/api/schedules/${plain.id}/run`);
    expect(other.status).toBe(201);
    expect((await call('POST', `/api/schedules/${body.id}/chat`, { text: 'Take B' })).status).toBe(400); // the slot is taken now
    expect(one(body.id).question).toBe('A or B?'); // and the question is not lost
    await ended(other.body.id);
    tick(port, body.nextAt + 1500);
    expect((await call('POST', `/api/schedules/${body.id}/chat`, { text: '  ' })).status).toBe(400);
    expect((await call('POST', `/api/schedules/${body.id}/chat`, { text: 'Take B' })).status).toBe(201);
    expect(one(body.id).question).toBeUndefined();
    await ended(one(body.id).runId!);
    tick(port, body.nextAt + 2000);
    expect(one(body.id).step).toBe(1);
    expect(getRun(one(body.id).runId!)!.task).toContain('CHOSE-B');
    expect((await call('POST', `/api/schedules/${body.id}/chat`, { text: 'again' })).status).toBe(400);
  });

  it('an answer still works when the asking run is gone, as after a restart', async () => {
    bots(t => (t.includes('Take B') ? 'CHOSE-B' : 'QUESTION: A or B?'));
    const { body } = await team();
    tick(port, body.nextAt);
    await ended(one(body.id).runId!);
    tick(port, body.nextAt + 1000);
    const stored = JSON.stringify(loadSchedules()).replaceAll(/"askedBy":"[^"]+"/g, '"askedBy":"gone"');
    getDb().prepare("UPDATE settings SET value = ? WHERE key = 'schedules'").run(stored);
    resetSchedulesForTests();
    expect((await call('POST', `/api/schedules/${body.id}/chat`, { text: 'Take B' })).status).toBe(201);
    const task = getRun(one(body.id).runId!)!.task;
    for (const part of ['Find news about cats', 'A or B?', 'Take B']) expect(task).toContain(part);
  });

  it('tells the desktop app about a question and the end, without the report', async () => {
    const news: { title: string; body: string }[] = [];
    const off = onTeamNews(n => { news.push(n); });
    try {
      bots(t => (t.includes('Take B') ? 'SECRET-1' : t.startsWith('Find') ? 'SECRET-0\nQUESTION: A or B?' : 'SECRET-2'));
      const { body } = await team();
      const pass = async (at: number) => { const id = one(body.id).runId; if (id) await ended(id); tick(port, at); };
      await pass(body.nextAt); await pass(body.nextAt + 1000);
      expect(news.map(n => n.body)).toEqual(['A or B?']);
      await call('POST', `/api/schedules/${body.id}/chat`, { text: 'Take B' });
      await pass(body.nextAt + 2000); await pass(body.nextAt + 3000);
      while (one(body.id).runId) await pass(body.nextAt + 4000);
      expect(news).toHaveLength(2);
      expect(news[1].title).toMatch(/ is done$/);
      expect(JSON.stringify(news)).not.toContain('SECRET');
    } finally { off(); }
  });

  it('a team without a time runs only when it is told to', async () => {
    bots(() => 'ok');
    const { body } = await call('POST', '/api/schedules', { name: 'By hand', when: { every: 'never' }, steps: [{ recipeId: finder, values: { topic: 'x' } }, { recipeId: writer }] });
    tick(port, Date.now() + 400 * 24 * 3600_000);
    expect(one(body.id)).toMatchObject({ enabled: true, nextAt: body.nextAt });
    expect(one(body.id).lastStatus).toBeUndefined();
    const run = (await call('POST', `/api/schedules/${body.id}/run`)).body;
    expect(isTeamRun(run.id)).toBe(true);
    await ended(run.id);
  });

  it('the model picked for a bot decides where it runs, and Private is stronger', async () => {
    const asked: (string | undefined)[][] = [];
    setAgentChatForTests(async (_m, _t, o) => { asked.push([o.model, o.mode]); return { content: 'ok', toolCalls: [] }; });
    const recipe = async (mode: string) => (await call('POST', '/api/recipes', { name: mode, prompt: 'Do it', folder: work, mode })).body.id as string;
    const [secret, cloudy] = [await recipe('private'), await recipe('cloud')];
    getDb().prepare("INSERT INTO models (platform, model_id, display_name, enabled, intelligence_rank, speed_rank) VALUES ('nvidia', 'big/cloud', 'Big', 1, 1, 1)").run();
    const post = (a: object, b: object) => call('POST', '/api/schedules', { name: 'M', when: { every: 'never' }, steps: [a, b] });
    const refused = await post({ recipeId: cloudy, model: 'big/cloud' }, { recipeId: secret, model: 'big/cloud' });
    expect(refused.status).toBe(400);
    expect(refused.body.error.message).toMatch(/^private: .*Private/);
    const { body } = await call('POST', '/api/schedules', { name: 'M', when: { every: 'never' }, steps: [{ recipeId: writer, model: 'big/cloud' }, { recipeId: writer, model: 'cloud' }, { recipeId: secret }] });
    await ended((await call('POST', `/api/schedules/${body.id}/run`)).body.id);
    for (let i = 0; i < 2; i++) { tick(port, Date.now()); await ended(one(body.id).runId!); }
    tick(port, Date.now()); // files the last one
    expect(asked).toEqual([['big/cloud', 'cloud'], [undefined, 'cloud'], [undefined, 'private']]);
  });

  it('keeps a chat: a round, a job for one bot, an edit that keeps the chat, and delete', async () => {
    bots(t => (t.includes('Shorter') ? 'SHORT-POST' : t.startsWith('Find') ? 'REPORT-ONE' : 'LONG-POST'));
    const { body } = await team();
    const chat = async () => (await call('GET', `/api/schedules/${body.id}/chat`)).body.map((l: { who: string; name?: string; text: string }) => [l.who, l.name ?? '', l.text]);
    const send = (b: object) => call('POST', `/api/schedules/${body.id}/chat`, b);
    const turn = async () => { await ended(one(body.id).runId!); tick(port, Date.now()); };
    expect((await send({ text: '  ' })).status).toBe(400);
    expect((await send({ text: 'Only about kittens' })).status).toBe(201);
    expect((await send({ text: 'And now?' })).status).toBe(400); // still working
    expect((await call('PUT', `/api/schedules/${body.id}`, { name: 'X', when: { every: 'never' }, steps: [{ recipeId: writer }] })).status).toBe(400);
    await turn(); await turn();
    expect(tasks[0]).toContain('Only about kittens');
    expect(tasks[1]).toContain('Only about kittens');
    expect((await send({ text: 'Shorter please', step: 1 })).status).toBe(201);
    await turn();
    expect(one(body.id).runId).toBeUndefined();
    expect(tasks[2]).toContain('REPORT-ONE'); // still reads the bot before it
    expect(tasks[2]).toContain('LONG-POST');
    const said = [['you', '', 'Only about kittens'], ['bot', 'Finder', 'REPORT-ONE'], ['bot', 'Writer', 'LONG-POST'], ['you', 'Writer', 'Shorter please'], ['bot', 'Writer', 'SHORT-POST']];
    expect(await chat()).toEqual(said);
    const put = await call('PUT', `/api/schedules/${body.id}`, { name: 'Solo', when: { every: 'never' }, steps: [{ recipeId: writer }] });
    expect(put.body).toMatchObject({ name: 'Solo', steps: [{ recipeId: writer }] });
    expect(await chat()).toEqual(said);
    // A plain new round has forgotten what was written before.
    await call('POST', `/api/schedules/${body.id}/run`); await turn();
    expect(tasks[3]).not.toContain('Shorter please');
    await call('DELETE', `/api/schedules/${body.id}`);
    expect(getDb().prepare("SELECT COUNT(*) AS n FROM settings WHERE key LIKE 'team-chat:%'").get()).toEqual({ n: 0 });
  });

  it('stops at the bot that failed and says which one', async () => {
    let calls = 0;
    setAgentChatForTests(async () => { calls++; throw new Error('model broke'); });
    const { body } = await team();
    tick(port, body.nextAt);
    await ended(one(body.id).runId!);
    const before = calls;
    tick(port, body.nextAt + 1000);
    expect(one(body.id).lastStatus).toBe('error');
    expect(one(body.id).lastMessage).toContain('Finder');
    expect(one(body.id).runId).toBeUndefined();
    tick(port, body.nextAt + 2000);
    expect(calls).toBe(before);
  });

  it('stops when a later recipe was deleted', async () => {
    bots(() => 'fine');
    const gone = (await call('POST', '/api/recipes', { name: 'Gone', prompt: 'x', folder: work })).body.id;
    const { body } = await call('POST', '/api/schedules', { name: 'T', when: { every: 'hours', hours: 1 }, steps: [{ recipeId: writer }, { recipeId: gone }] });
    await call('DELETE', `/api/recipes/${gone}`);
    tick(port, body.nextAt);
    await ended(one(body.id).runId!);
    tick(port, body.nextAt + 1000);
    expect(one(body.id)).toMatchObject({ lastStatus: 'error', lastMessage: 'Its recipe was deleted' });
    expect(one(body.id).runId).toBeUndefined();
  });

  it('a team runs up to six hours late; a single recipe still has ten minutes', async () => {
    bots(() => 'fine');
    const plain = (await call('POST', '/api/schedules', { recipeId: writer, when: { every: 'hours', hours: 1 } })).body;
    const { body } = await team();
    const woke = Math.max(plain.nextAt, body.nextAt) + GRACE_MS + 60_000;
    tick(port, woke);
    expect(one(plain.id).lastStatus).toBe('missed');
    expect(one(body.id).runId).toBeTruthy();
    await ended(one(body.id).runId!);
    stopRun(one(body.id).runId!);
    const late = (await team()).body;
    resetSchedulesForTests();
    tick(port, late.nextAt + TEAM_GRACE_MS + 1);
    expect(one(late.id).lastStatus).toBe('missed');
  });

  it('a restart in the middle ends the round, and the next round starts at the first bot', async () => {
    bots(() => 'fine');
    const { body } = await team();
    tick(port, body.nextAt);
    await ended(one(body.id).runId!);
    tick(port, body.nextAt + 1000);
    const stored = loadSchedules().map(s => ({ ...s, runId: 'gone' }));
    getDb().prepare("UPDATE settings SET value = ? WHERE key = 'schedules'").run(JSON.stringify(stored));
    resetSchedulesForTests();
    tick(port, body.nextAt + 2000);
    expect(one(body.id)).toMatchObject({ lastStatus: 'interrupted' });
    expect(one(body.id).step).toBeUndefined();
    tick(port, one(body.id).nextAt);
    expect(one(body.id).step).toBe(0);
  });
});
