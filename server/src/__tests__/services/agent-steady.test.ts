import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { beforeEach, describe, expect, it } from 'vitest';
import { getDb, initDb } from '../../db/index.js';
import { settleOldRuns } from '../../services/agent-store.js';
import { applyEdit } from '../../services/agent-files.js';
import { answerApproval, callProblem, clipOutput, goingRound, startRun, withScratchpad, type AgentRun, type ChatMessage, type ChatReply } from '../../services/agent.js';

const file = (text: string) => { const f = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'steady-')), 'a.py'); fs.writeFileSync(f, text); return f; };

describe('long command output', () => {
  it('keeps the end and the lines that name a problem', () => {
    const noise = (n: number) => Array.from({ length: n }, (_, i) => `step ${i} ok`).join('\n');
    const out = clipOutput(`START\n${noise(3000)}\nFAILED parts/p23.json: bad comma\n${noise(3000)}\nBUILD BROKEN`);
    expect(out.length).toBeLessThan(9000);
    expect(out.startsWith('START')).toBe(true);
    expect(out).toContain('FAILED parts/p23.json: bad comma');
    expect(out.endsWith('BUILD BROKEN')).toBe(true);
  });
  it('leaves short output alone', () => expect(clipOutput('ok')).toBe('ok'));
});

describe('an edit with the wrong indentation', () => {
  it('moves all new lines to where the old ones stand', () => {
    const f = file('class A:\n    def f(self):\n        return 1\n');
    expect(applyEdit(f, 'def f(self):\n    return 1', 'def f(self):\n    x = 2\n    return x')).toBe('class A:\n    def f(self):\n        x = 2\n        return x\n');
  });
  it('keeps Windows line endings', () => {
    const f = file('def f():\r\n    a = 1\r\n    b = 2\r\n');
    expect(applyEdit(f, 'a = 1\nb = 2', 'a = 3\nb = 4')).toBe('def f():\r\n    a = 3\r\n    b = 4\r\n');
  });
});

describe('a call that cannot run', () => {
  const schema = { type: 'object', required: ['path', 'content'] };
  it('says what is wrong with it', () => {
    expect(callProblem({ name: 'write_file', args: {}, broken: true }, schema, [])).toMatch(/not valid JSON.*in parts/);
    expect(callProblem({ name: 'write_file', args: { path: 'a' } }, schema, [])).toMatch(/needs content/);
    expect(callProblem({ name: 'nope', args: {} }, undefined, ['read_file'])).toMatch(/Unknown or disabled tool: nope.*read_file/);
    expect(callProblem({ name: 'write_file', args: { path: 'a', content: '' } }, schema, [])).toBeNull();
  });
});

it('the progress note stays the same until the history is cut again', () => {
  const run = { task: 't', steps: Array.from({ length: 6 }, (_, i) => ({ id: i, at: 0, kind: 'tool', tool: 'read_file', args: { i }, status: 'done' })) } as unknown as AgentRun;
  const msgs: ChatMessage[] = [{ role: 'system', content: 's' }, { role: 'user', content: 'u' }];
  const memo = {};
  const first = withScratchpad(run, msgs, 5, memo)[1]!.content;
  run.steps.push({ id: 9, at: 0, kind: 'tool', tool: 'run_command', args: {}, status: 'done' });
  expect(withScratchpad(run, msgs, 5, memo)[1]!.content).toBe(first);
  expect(withScratchpad(run, msgs, 7, memo)[1]!.content).toContain('run_command');
});

describe('the loop', () => {
  let dir: string;
  beforeEach(() => { initDb(':memory:'); dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'steady-'))); });
  const calls = (...c: [string, Record<string, unknown>][]): ChatReply => ({ content: null, toolCalls: c.map(([name, args], i) => ({ name, args, id: `c${i}` })), model: 'm' });
  const say = (content: string, more: Partial<ChatReply> = {}): ChatReply => ({ content, toolCalls: [], model: 'm', ...more });
  /** Plays the replies, approves everything, and returns the run with what the model saw last. */
  async function play(replies: ChatReply[], task = 't') {
    let i = 0; let seen: ChatMessage[] = [];
    const run = startRun({ task, folder: dir }, async m => { seen = structuredClone(m); return replies[i++] ?? say('end'); }, undefined, { save: true });
    for (let n = 0; n < 800 && ['running', 'waiting'].includes(run.status); n++) {
      const p = run.steps.find(s => s.status === 'pending');
      if (p) answerApproval(run.id, p.id, true);
      await new Promise(r => setTimeout(r, 10));
    }
    return { run, seen, tools: run.steps.filter(s => s.kind === 'tool'), used: i };
  }

  it('runs several calls of one reply in order and answers each', async () => {
    const { run, seen } = await play([calls(['write_file', { path: 'a.txt', content: '1' }], ['edit_file', { path: 'a.txt', old_text: '1', new_text: '2' }], ['read_file', { path: 'a.txt' }]), say('done')]);
    expect(run.status).toBe('done');
    expect(fs.readFileSync(path.join(dir, 'a.txt'), 'utf8')).toBe('2');
    expect(seen.filter(m => m.role === 'tool').map(m => m.tool_call_id)).toEqual(['c0', 'c1', 'c2']);
  });
  it('stops at the first call that fails: what follows is answered, not run', async () => {
    const { seen, tools } = await play([calls(['run_command', { command: 'exit 3' }], ['write_file', { path: 'b.txt', content: 'x' }]), say('done')]);
    expect(tools.map(s => s.status)).toEqual(['failed']);
    expect(fs.existsSync(path.join(dir, 'b.txt'))).toBe(false);
    expect(seen.at(-1)).toMatchObject({ role: 'tool', tool_call_id: 'c1', content: expect.stringContaining('Not run') });
  });
  it('does not write over a file it has never read', async () => {
    fs.writeFileSync(path.join(dir, 'p.json'), '{"size": 4,}');
    const { tools } = await play([calls(['write_file', { path: 'p.json', content: '{"size": 24}' }]), calls(['read_file', { path: 'p.json' }]), calls(['write_file', { path: 'p.json', content: '{"size": 4}' }]), calls(['write_file', { path: 'new.txt', content: 'x' }]), say('done'), say('done')]);
    expect(tools.map(s => s.status)).toEqual(['failed', 'done', 'done', 'done']);
    expect(tools[0]!.result).toContain('not read all of it');
    expect(fs.readFileSync(path.join(dir, 'p.json'), 'utf8')).toBe('{"size": 4}');
  });
  it('shows the end of a file that is just under and just over the limit', async () => {
    for (const size of [11_900, 12_100, 15_900]) {
      const lines = Array.from({ length: Math.floor(size / 20) }, (_, i) => `line ${i}`.padEnd(19, '.'));
      fs.writeFileSync(path.join(dir, 'm.txt'), [...lines, 'THE END'].join('\n'));
      const { tools } = await play([calls(['read_file', { path: 'm.txt' }]), say('done')]);
      const shown = tools[0]!.result!;
      if (!shown.includes('THE END')) expect(shown).toMatch(/\[lines 1-\d+ of \d+; read_file with offset \d+ for more\]$/);
      expect(shown).not.toContain('[truncated');
    }
  });
  it('a long file must be read to its last line before it is written over', async () => {
    const text = Array.from({ length: 700 }, (_, i) => `line ${i}`.padEnd(19, '.')).join('\n');
    fs.writeFileSync(path.join(dir, 'm.txt'), text);
    const write = calls(['write_file', { path: 'm.txt', content: 'new' }]);
    const part = (offset: number) => calls(['read_file', { path: 'm.txt', offset }]);
    const { tools } = await play([part(1), write, part(200), part(400), part(600), write, say('done'), say('done')]);
    expect(tools.map(s => s.status)).toEqual(['done', 'failed', 'done', 'done', 'done', 'done']);
    expect(fs.readFileSync(path.join(dir, 'm.txt'), 'utf8')).toBe('new');
  });
  it('says that one very long line was not shown whole, and does not count it as read', async () => {
    fs.writeFileSync(path.join(dir, 'min.js'), 'x'.repeat(20_000));
    const { tools } = await play([calls(['read_file', { path: 'min.js' }]), calls(['write_file', { path: 'min.js', content: 'y' }]), say('done')]);
    expect(tools[0]!.result).toContain('20000 characters long, only its first 8000 are shown');
    expect(tools[1]!.status).toBe('failed');
  });
  it('a follow-up may write over what an earlier message read, but not over what was only named', async () => {
    for (const f of ['read.txt', 'named.txt']) fs.writeFileSync(path.join(dir, f), 'old');
    const first = await play([calls(['read_file', { path: 'read.txt' }]), say('done')]);
    let i = 0;
    const replies = [calls(['write_file', { path: 'read.txt', content: 'new' }]), calls(['write_file', { path: 'named.txt', content: 'new' }]), say('done'), say('done')];
    const run = startRun({ task: 'change read.txt and named.txt', folder: dir, followUp: first.run.id }, async () => replies[i++] ?? say('end'), undefined, { save: true });
    for (let n = 0; n < 800 && ['running', 'waiting'].includes(run.status); n++) {
      const p = run.steps.find(s => s.status === 'pending');
      if (p) answerApproval(run.id, p.id, true);
      await new Promise(r => setTimeout(r, 10));
    }
    expect(run.root).toBe(first.run.id);
    expect(run.steps.filter(s => s.kind === 'tool').map(s => s.status)).toEqual(['done', 'failed']);
  });
  it('asks once about open steps of its own plan', async () => {
    const { run, used, seen } = await play([calls(['plan', { items: [{ text: 'one', done: true }, { text: 'two', done: false }] }]), say('done'), say('really done')]);
    expect(used).toBe(3);
    expect(seen.at(-1)!.content).toMatch(/open steps:\n- two/);
    expect(run.steps.at(-1)!.text).toBe('really done');
    expect(run.plan).toHaveLength(2);
  });
  it('keeps the full answer when the last reply only points back to it', async () => {
    const plan = calls(['plan', { items: [{ text: 'two', done: false }] }]);
    const script = 'A line of the script. '.repeat(60).trim();
    const lost = await play([plan, say(script), say('Done. See my previous response.')]);
    expect(lost.run.steps.at(-1)!.text).toBe(`${script}\n\nDone. See my previous response.`);
    const again = await play([plan, say(script), say(`${script} Better.`)]);
    expect(again.run.steps.at(-1)!.text).toBe(`${script} Better.`);
  });
  it('goes on after a reply that was cut off, and gives up on endless empty ones with an error', async () => {
    const cut = await play([say('The answer is', { cut: true }), say('The answer is 4.')]);
    expect(cut.run.steps.at(-1)!.text).toBe('The answer is 4.');
    const empty = await play([say(''), say(''), say('')]);
    expect(empty.run.status).toBe('error');
    expect(empty.used).toBe(3);
  });
  it('says so when the checks of the project still fail', async () => {
    fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ scripts: { test: 'node -e "process.exit(1)"' } }));
    const { run } = await play([calls(['write_file', { path: 'a.txt', content: '1' }]), say('done'), say('done'), say('done'), say('All good!')]);
    expect(run.steps.at(-1)!.text).toMatch(/All good!|done/);
    expect(run.steps.at(-1)!.text).toMatch(/npm test --silent\) still fail/);
  }, 20_000);
  it('a run left over from a closed app is settled at the start', async () => {
    getDb().prepare('INSERT INTO agent_runs (id, root, run_json, messages_json, created_at_ms, updated_at_ms) VALUES (?, ?, ?, ?, 1, 1)').run('old', 'old', JSON.stringify({ id: 'old', task: 'x', status: 'running', steps: [] }), '[]');
    expect(settleOldRuns()).toBe(1);
    expect(settleOldRuns()).toBe(0);
  });
});

it('sees a circle of several steps, but not a result that changes', () => {
  const lap = ['a\n1', 'b\n2'];
  expect(goingRound([...lap, ...lap, ...lap, 'a'])).toBe(2);
  expect(goingRound([...lap, ...lap, 'a\n1', 'b\nother', 'a'])).toBe(0);
  expect(goingRound(['a\n1', 'a\n2', 'a'])).toBe(1);
  expect(goingRound(['b\n1', 'a\n2', 'a'])).toBe(0);
});
