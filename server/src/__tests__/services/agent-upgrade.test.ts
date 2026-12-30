import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import sharp from 'sharp';
import { beforeEach, describe, expect, it } from 'vitest';
import { getDb, initDb } from '../../db/index.js';
import { cutPoint, historySize, lookBack, readNotes, withNotes } from '../../services/agent-history.js';
import { runHelper } from '../../services/agent-helper.js';
import { keepPicture, withPictures } from '../../services/agent-media.js';
import { getMemory, memoryBlock, recall, remember } from '../../services/memory.js';
import { answerApproval, getRun, rateRun, startRun, type AgentRun, type ChatFn, type ChatMessage, type ChatReply, type RoutingInfo } from '../../services/agent.js';

let dir: string;
beforeEach(() => { initDb(':memory:'); dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'upgrade-'))); });
const calls = (...c: [string, Record<string, unknown>][]): ChatReply => ({ content: null, toolCalls: c.map(([name, args], i) => ({ name, args, id: `c${i}` })), model: 'm' });
const say = (content: string, more: Partial<ChatReply> = {}): ChatReply => ({ content, toolCalls: [], model: 'm', ...more });
const NOTES = `GOAL: sort the files\nREQUESTS: none\nFACTS: the code of file 0 is KIWI-77 ${'x'.repeat(150)}\nFAILED: none\nNEXT: go on`;
type Seen = { messages: ChatMessage[]; tools: any[]; mode?: string };
/** Runs a job with a scripted model. `asked`: what the person was asked. */
async function play(answer: (seen: Seen, n: number) => ChatReply | Promise<ChatReply>, o: { input?: Record<string, unknown>; opts?: Parameters<typeof startRun>[3]; approve?: boolean } = {}) {
  const seen: Seen[] = [], asked: string[] = [];
  const chat: ChatFn = async (messages, tools, opts) => { seen.push({ messages: structuredClone(messages), tools, mode: opts.mode }); return answer(seen.at(-1)!, seen.length); };
  const run = startRun({ task: 'do the job', folder: dir, ...o.input } as Parameters<typeof startRun>[0], chat, undefined, o.opts);
  while (run.status === 'running' || run.status === 'waiting') {
    const p = run.steps.find(s => s.status === 'pending');
    if (p) { asked.push(p.tool!); answerApproval(run.id, p.id, o.approve ?? true); }
    await new Promise(r => setTimeout(r, 5));
  }
  return { run, seen, asked, final: run.steps.at(-1)!.text ?? '' };
}
const last = (s: Seen) => s.messages.at(-1)!.content as string;
const routing = (over: Partial<RoutingInfo> = {}): RoutingInfo => ({ privateOnly: () => false, checkMode: () => null, ...over });

describe('notes in a long job', () => {
  const tool = (n: number, size: number): ChatMessage[] => [{ role: 'assistant', content: '', tool_calls: [{ id: `c${n}`, function: { name: 'read_file', arguments: '{}' } }] }, { role: 'tool', tool_call_id: `c${n}`, content: `${n} `.padEnd(size, 'x') }];

  it('never cuts between a call and its result, and only when it is worth it', () => {
    const m: ChatMessage[] = [{ role: 'system', content: 's' }, { role: 'user', content: 't' }, ...Array.from({ length: 10 }, (_, i) => tool(i, 5000)).flat()];
    const at = cutPoint(m, 1, 40_000)!;
    expect(m[at]!.role).toBe('assistant');
    expect(historySize(m.slice(at))).toBeLessThanOrEqual(14_100);
    expect(cutPoint(m, at, 40_000)).toBeNull();
    const view = withNotes(m, { upTo: at, text: 'NOTES' }, 1, 40_000);
    expect(view[1]!.content).toContain('NOTES');
    expect(view[1]!.content).toMatch(/word for word:\]\nt$/);
    expect(view.slice(2)).toEqual(m.slice(at));
  });

  it('does not take a tool call, a cut-off or a missing answer for notes', () => {
    expect(readNotes(say(NOTES))).toContain('KIWI-77');
    expect(readNotes(say(NOTES, { cut: true }))).toBeNull();
    expect(readNotes(say('Sure!'))).toBeNull();
    expect(readNotes(calls(['read_file', {}]))).toBeNull();
  });

  it('writes notes once the job is too long, goes on from them, and finds an old result again', async () => {
    for (let i = 0; i < 20; i++) fs.writeFileSync(path.join(dir, `f${i}.txt`), `file ${i} marker-${i} ${'lorem '.repeat(1800)}`);
    let step = 0, wrote = 0;
    const { run, seen, final } = await play(s => {
      if (last(s).startsWith('[This conversation is getting too long')) { wrote++; return say(NOTES); }
      if (step < 14) return calls(['read_file', { path: `f${step++}.txt` }]);
      if (step++ === 14) return calls(['look_back', { query: 'marker-1 f1.txt' }]);
      return say(`Found: ${/file 1 marker-1 /.test(last(s))}`);
    }, { input: { task: 'read them all, rule: never touch f3.txt' } });
    expect(run.status).toBe('done');
    expect(final).toBe('Found: true');
    expect(wrote).toBeGreaterThan(0);
    const end = seen.at(-1)!.messages;
    expect(JSON.stringify(end)).toContain('KIWI-77');
    expect(JSON.stringify(end)).toContain('never touch f3.txt');
    for (const s of seen) for (const [i, m] of s.messages.entries()) if (m.role === 'tool') expect(['tool', 'assistant']).toContain(s.messages[i - 1]!.role);
    expect(run.steps.some(s => s.kind === 'model' && s.text!.startsWith('Notes on the work so far'))).toBe(true);
  });

  it('goes on without notes when the model cannot write them, and does not keep asking', async () => {
    for (let i = 0; i < 20; i++) fs.writeFileSync(path.join(dir, `f${i}.txt`), 'lorem '.repeat(1900));
    let step = 0, wrote = 0;
    const { run } = await play(s => {
      if (last(s).startsWith('[This conversation is getting too long')) { wrote++; return say('ok'); }
      return step < 16 ? calls(['read_file', { path: `f${step++}.txt` }]) : say('Finished, all sixteen files were read.');
    });
    expect(run.status).toBe('done');
    expect(wrote).toBe(2);
    expect(run.notes).toBeUndefined();
  });

  it('a follow-up message continues from the same notes', async () => {
    for (let i = 0; i < 14; i++) fs.writeFileSync(path.join(dir, `f${i}.txt`), 'lorem '.repeat(1900));
    let step = 0;
    const first = await play(s => last(s).startsWith('[This conversation') ? say(NOTES) : step < 12 ? calls(['read_file', { path: `f${step++}.txt` }]) : say('All files were read.'), { opts: { save: true } });
    const next = await play(() => say('The code is KIWI-77.'), { input: { task: 'what was the code?', followUp: first.run.id }, opts: { save: true } });
    expect(JSON.stringify(next.seen[0]!.messages)).toContain('KIWI-77');
    expect(last(next.seen[0]!)).toContain('what was the code?');
    expect(historySize(next.seen[0]!.messages)).toBeLessThan(60_000);
  });

  it('look_back shows the right part of a long result', () => {
    const run = { steps: [{ id: 4, kind: 'tool', at: 0, tool: 'run_command', args: { command: 'build' }, status: 'failed', result: `${'a '.repeat(3000)}the zebra crossed${' b'.repeat(2000)}` }] } as unknown as AgentRun;
    expect(lookBack(run, [], { query: 'zebra' })).toContain('the zebra crossed');
    expect(lookBack(run, [], { step: 4 }).length).toBeGreaterThan(9000);
    expect(lookBack(run, [], { step: 9 })).toMatch(/no result/);
    expect(lookBack(run, [], { query: 'giraffe' })).toMatch(/Nothing/);
  });
});

describe('pictures', () => {
  const png = () => sharp({ create: { width: 3000, height: 200, channels: 3, background: '#f00' } }).png().toBuffer();
  const sees = { routing: routing({ canSee: () => true }) };

  it('shows a picture of the folder to the model on this PC, after the tool result, and never to a cloud model', async () => {
    fs.writeFileSync(path.join(dir, 'a.png'), await png());
    const { run, seen } = await play((_s, n) => (n === 1 ? calls(['view_image', { path: 'a.png' }]) : say('It is a red bar.')), { opts: sees });
    expect(run.status).toBe('done');
    const m = seen[1]!.messages;
    expect(seen[1]!.mode).toBe('private');
    expect(m.at(-2)!.role).toBe('tool');
    const parts = m.at(-1)!.content as unknown as any[];
    expect(parts[1].image_url.url).toMatch(/^data:image\/jpeg;base64,/);
    expect((await sharp(Buffer.from(parts[1].image_url.url.split(',')[1], 'base64')).metadata()).width).toBe(1024);
    expect(m.at(-1)).not.toHaveProperty('images');
    const sent = JSON.stringify(withPictures([{ role: 'user', content: 'x', images: run.seen! }], false));
    expect(sent).not.toContain('base64');
    expect(sent).toContain('stay on this PC');
  });

  it('is not offered to a model without eyes, and refuses files outside the folder and files that are no picture', async () => {
    const blind = await play(() => say('Finished with it.'));
    expect(JSON.stringify(blind.seen[0]!.tools)).not.toContain('view_image');
    fs.writeFileSync(path.join(dir, 'x.png'), 'not a picture');
    fs.writeFileSync(path.join(dir, 'y.svg'), '<svg xmlns="http://www.w3.org/2000/svg" width="9" height="9"/>');
    const r = await play((_s, n) => (n === 1 ? calls(['view_image', { path: '../../secret.png' }]) : n === 2 ? calls(['view_image', { path: 'x.png' }]) : n === 3 ? calls(['view_image', { path: 'y.svg' }]) : say('None of them could be opened.')), { opts: sees });
    expect(r.run.steps.filter(s => s.tool === 'view_image').map(s => s.status)).toEqual(['failed', 'failed', 'failed']);
    expect(r.run.seen).toBeUndefined();
  });

  it('keeps the newest few and lets older ones go three at a time', async () => {
    const id = await keepPicture(await png());
    const count = (n: number) => (JSON.stringify(withPictures(Array.from({ length: n }, () => ({ role: 'user' as const, content: 'p', images: [id] })), true)).match(/base64/g) ?? []).length;
    expect([1, 4, 5, 6, 7, 8].map(count)).toEqual([1, 4, 2, 3, 4, 2]);
  });
});

describe('helpers', () => {
  const cloud = { cloudReady: () => true, routing: routing() };
  const isHelper = (s: Seen) => String(s.messages[0]!.content).startsWith('You are a helper.');

  it('a helper on this PC reads with a fresh start and only its report comes back', async () => {
    fs.writeFileSync(path.join(dir, 'a.txt'), `the port is 4711 ${'noise '.repeat(500)}`);
    const { run, seen, asked } = await play(s => {
      if (isHelper(s)) return s.messages.length === 2 ? calls(['read_file', { path: 'a.txt' }], ['write_file', { path: 'b.txt', content: 'no' }]) : say('4711 (a.txt line 1)');
      return s.messages.some(m => m.role === 'tool') ? say(`Report: ${last(s)}`) : calls(['helper', { questions: ['Which port?'], where: 'pc' }]);
    });
    expect(run.steps.at(-1)!.text).toContain('4711 (a.txt line 1)');
    expect(asked).toEqual([]);
    expect(fs.existsSync(path.join(dir, 'b.txt'))).toBe(false);
    const helper = seen.filter(isHelper);
    expect(helper[0]!.tools.map((t: any) => t.function.name).sort()).toEqual(['list_folder', 'read_file', 'repo_map', 'search_files']);
    expect(helper.every(s => s.mode === 'private')).toBe(true);
    expect(JSON.stringify(seen.at(-1)!.messages)).not.toContain('noise noise');
  });

  it('cloud helpers run together, see the question only, and need a yes each time once this PC was read', async () => {
    fs.writeFileSync(path.join(dir, 'a.txt'), 'SECRET-IN-FILE');
    let together = 0, most = 0;
    const script = (first: boolean) => async (s: Seen): Promise<ChatReply> => {
      if (isHelper(s)) { together++; most = Math.max(most, together); await new Promise(r => setTimeout(r, 30)); together--; expect(s.mode).toBe('cloud'); expect(s.tools).toEqual([]); expect(JSON.stringify(s.messages)).not.toMatch(/SECRET-IN-FILE|upgrade-/); return say('An answer.'); }
      const done = s.messages.filter(m => m.role === 'tool').length;
      if (first && done === 0) return calls(['read_file', { path: 'a.txt' }]);
      return done < (first ? 3 : 1) ? calls(['helper', { questions: ['What is A?', `What is B? ${done}`], where: 'cloud' }]) : say('Both questions were answered.');
    };
    const free = await play(script(false), { input: { cloudHelp: 'ask' }, opts: cloud });
    expect(free.asked).toEqual([]);
    expect(most).toBe(2);
    const read = await play(script(true), { input: { cloudHelp: 'ask' }, opts: cloud });
    expect(read.asked).toEqual(['helper', 'helper']);
    expect(read.run.cloudOk).toBeUndefined();
  });

  it('never uses a cloud helper on Private, on Local, without the setting, or for a private question', async () => {
    const tryIt = async (input: Record<string, unknown>, opts: any, q = 'What is A?') => {
      const r = await play((_s, n) => (n === 1 ? calls(['helper', { questions: [q], where: 'cloud' }]) : say('That did not work here.')), { input, opts });
      expect(r.seen.some(s => s.mode === 'cloud')).toBe(false);
      return r;
    };
    const priv = await tryIt({ cloudHelp: 'ask' }, { cloudReady: () => true, routing: routing({ privateOnly: () => true }) });
    expect(JSON.stringify(priv.seen[0]!.tools)).not.toContain('"cloud"');
    await tryIt({ cloudHelp: 'ask', mode: 'private' }, cloud);
    await tryIt({}, cloud);
    await tryIt({ cloudHelp: 'ask' }, { ...cloud, cloudReady: () => false });
  });

  it('stops looking after twelve calls and still reports', async () => {
    let n = 0;
    const text = await runHelper('q', { where: '', tools: [{ type: 'function', function: { name: 'search_files' } }], use: async () => `r${n}`, ask: async (_m, tools) => (tools.length ? calls(['search_files', { query: `w${n++}` }]) : say('What I know so far.')) });
    expect(text).toBe('What I know so far.');
    expect(n).toBe(11);
  });
});

describe('background programs', () => {
  it('asks before it starts one, tests it, and leaves nothing running', async () => {
    fs.writeFileSync(path.join(dir, 's.js'), `console.log('pid ' + process.pid); console.log('listening'); setInterval(() => {}, 1000);`);
    const { run, asked, final } = await play((s, n) => (n === 1 ? calls(['start_program', { command: 'node s.js', wait_for: 'listening' }]) : say(`Seen: ${/pid (\d+)/.exec(last(s))?.[1]}`)));
    expect(asked).toEqual(['start_program']);
    expect(run.steps[0]!.result).toContain('It is running.');
    const pid = Number(/Seen: (\d+)/.exec(final)![1]);
    expect(() => process.kill(pid, 0)).toThrow();
  }, 60_000);
});

describe('what a memory is worth', () => {
  const fact = (text: string) => remember(getDb(), { kind: 'fact', text, scope: dir }).memory!.id;
  const checked = async (exit: number, file = 'a.js') => {
    fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ scripts: { test: `node -e "process.exit(${exit})"` } }));
    fs.rmSync(path.join(dir, file), { force: true });
    return play((_s, n) => (n === 1 ? calls(['write_file', { path: file, content: `// ${exit}` }]) : say('The widget build is finished.')), { input: { task: 'fix the widget build' } });
  };

  it('goes up with checks that pass, down with checks that fail, and the thumb has the last word', async () => {
    const id = fact('the widget build needs node 22');
    const good = await checked(0);
    expect(getMemory(getDb(), id)).toMatchObject({ worked: 1, failed: 0 });
    rateRun(getRun(good.run.id)!, 'down');
    rateRun(getRun(good.run.id)!, 'down');
    expect(getMemory(getDb(), id)).toMatchObject({ worked: 0, failed: 1 });
    rateRun(getRun(good.run.id)!, 'up');
    expect(getMemory(getDb(), id)).toMatchObject({ worked: 1, failed: 0 });
    await checked(1);
    expect(getMemory(getDb(), id)).toMatchObject({ worked: 1, failed: 1 });
  }, 60_000);

  it('tests the agent wrote itself prove nothing', async () => {
    const id = fact('the widget build needs node 22');
    await checked(0, 'a.test.js');
    expect(getMemory(getDb(), id)).toMatchObject({ worked: 0, failed: 0 });
  }, 60_000);

  it('ranks good ones first and leaves out what only ever went wrong, unless it is pinned', () => {
    const a = fact('widget build: use the red door'), b = fact('widget build: use the blue door');
    getDb().prepare('UPDATE memories SET worked = 5 WHERE id = ?').run(b);
    expect(recall(getDb(), 'widget build door', { scope: dir }).map(m => m.id)).toEqual([b, a]);
    getDb().prepare('UPDATE memories SET failed = 3 WHERE id = ?').run(a);
    expect(memoryBlock(getDb(), { query: 'widget build door', scope: dir })).not.toContain('red door');
    getDb().prepare('UPDATE memories SET pinned = 1 WHERE id = ?').run(a);
    expect(memoryBlock(getDb(), { query: 'widget build door', scope: dir })).toContain('red door');
  });
});
