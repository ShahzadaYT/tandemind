import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { initDb } from '../../db/index.js';
import { answerApproval, startRun, type AgentRun, type AgentStep, type ChatFn, type ChatReply } from '../../services/agent.js';
import { allowForGood, isAllowed, lastingCommand, listAllowed, removeAllowed } from '../../services/agent-allowed.js';
import { proofOf } from '../../services/agent-proof.js';

let dir: string;
beforeEach(() => { initDb(':memory:'); dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'agent-proof-'))); });
afterEach(() => { fs.rmSync(dir, { recursive: true, force: true }); });

const call = (name: string, args: Record<string, unknown>): ChatReply => ({ content: null, toolCalls: [{ name, args }], model: 'fake/model' });
const say = (content: string): ChatReply => ({ content, toolCalls: [], model: 'fake/model' });
async function go(replies: ChatReply[], always = false) {
  const sent: string[] = [];
  let i = 0, asked = 0;
  const chat: ChatFn = async (messages: any[]) => { sent.push(String(messages.at(-1).content)); return replies[Math.min(i++, replies.length - 1)]!; };
  const run: AgentRun = startRun({ task: 'Do the job', folder: dir }, chat);
  for (let n = 0; n < 400 && (run.status === 'running' || run.status === 'waiting'); n++) {
    const s = run.steps.find(x => x.status === 'pending');
    if (s && answerApproval(run.id, s.id, true, false, false, always)) asked++;
    await new Promise(r => setTimeout(r, 10));
  }
  return { run, sent, asked };
}
const step = (tool: string, args: Record<string, unknown>, status: AgentStep['status'] = 'done'): AgentStep => ({ id: 1, at: 1, kind: 'tool', tool, args, status });

describe('proof before "done"', () => {
  it('counts what ran, not what is said', () => {
    const wrote = step('write_file', { path: 'app.py' });
    const ran = (status: AgentStep['status'] = 'done') => step('run_command', { command: 'python app.py' }, status);
    expect(proofOf([wrote], 'Done.').gaps).toHaveLength(1);
    expect(proofOf([wrote, ran()], 'Done.')).toMatchObject({ gaps: [], lines: [{ ok: true }, { ok: true }] });
    expect(proofOf([wrote, step('run_command', { command: 'echo ok' })], 'Done.').gaps).toHaveLength(1);
    expect(proofOf([wrote, ran('failed')], 'I tested it and all tests pass.').gaps).toHaveLength(2);
    expect(proofOf([ran(), wrote], 'Done.').gaps).toHaveLength(1); // changed after the test
    expect(proofOf([step('write_file', { path: 'notes.md' })], 'Done.').gaps).toEqual([]);
    expect(proofOf([], 'All tests pass.').gaps).toHaveLength(1);
    expect(proofOf([], 'I could not test it.').gaps).toEqual([]);
    expect(proofOf([wrote], 'All tests pass.', { command: 'npm test', ok: true })).toMatchObject({ gaps: [], lines: [{ ok: true, text: 'Passed: npm test' }, { ok: true }] });
  });

  it('asks once for what is missing and shows the truth under the answer', async () => {
    const { run, sent } = await go([call('write_file', { path: 'app.py', content: 'print(1)' }), say('All tests pass.'), say('Finished.')]);
    expect(sent.filter(s => s.includes('Not shown yet'))).toHaveLength(1);
    expect(run.steps.at(-1)).toMatchObject({ kind: 'final', proof: [{ ok: false, text: expect.stringContaining('app.py') }] });
  });
});

describe('allowed for good', () => {
  it('only takes commands that say plainly what they do', () => {
    for (const ok of ['npm test', 'npm run build', 'python tests/run.py --fast', 'cd app && npm test', 'git status']) expect(lastingCommand(ok), ok).toBe(ok);
    for (const no of ['npm install x', 'git push', 'git clean', 'unknown.exe a', 'npm test && unknown', 'npm test & npm run x', 'npm test | more', 'python %X%', 'python -c 1', 'npm test > a', '']) expect(lastingCommand(no), no).toBeNull();
  });

  it('holds for that exact command in that folder, protected only', () => {
    const t = { tool: 'run_command', args: { command: 'npm test' }, protected: true };
    expect(allowForGood(dir, t)).toBe(true);
    expect(isAllowed(dir, { ...t, args: { command: ' npm  test ' } })).toBe(true);
    expect(isAllowed(dir, { ...t, args: { command: 'npm test -- --x' } })).toBe(false);
    expect(isAllowed(dir, { ...t, protected: false })).toBe(false);
    expect(isAllowed(path.dirname(dir), t)).toBe(false);
    expect(isAllowed(dir, { ...t, tool: 'start_program' })).toBe(false);
    expect(removeAllowed(listAllowed()[0]!.id)).toBe(true);
    expect(isAllowed(dir, t)).toBe(false);
  });

  it('asks once for file changes there, but still for hidden files and after reading strangers', async () => {
    const write = (p: string) => call('write_file', { path: p, content: 'x' });
    expect((await go([write('a.txt'), say('ok')], true)).asked).toBe(1);
    const second = await go([write('b.txt'), say('ok')]);
    expect(second.asked).toBe(0);
    expect(second.run.steps[0]).toMatchObject({ always: true, status: 'done' });
    expect((await go([write('.hidden/config'), say('ok')])).asked).toBe(1);
    const strangers = await go([call('fetch_url', { url: 'http://127.0.0.1:9/x' }), write('c.txt'), say('ok')]);
    expect(strangers.asked).toBe(1);
    expect(strangers.run.steps.find(s => s.tool === 'write_file')!.canAlways).toBeUndefined();
  });
});
