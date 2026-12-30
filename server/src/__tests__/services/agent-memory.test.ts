import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { getDb, initDb, setSetting } from '../../db/index.js';
import { answerApproval, startRun, type AgentRun, type ChatFn, type ChatReply } from '../../services/agent.js';
import { listMemories, memoryBlock, remember } from '../../services/memory.js';

let dir: string;
beforeEach(() => { initDb(':memory:'); dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'agent-mem-'))); });
afterEach(() => { fs.rmSync(dir, { recursive: true, force: true }); });

const call = (name: string, args: Record<string, unknown>): ChatReply => ({ content: null, toolCalls: [{ name, args }], model: 'fake/model' });
const say = (content: string): ChatReply => ({ content, toolCalls: [], model: 'fake/model' });
async function go(task: string, replies: ChatReply[], opts: { private?: boolean; approve?: boolean; allowWeb?: boolean } = {}) {
  const systems: string[] = []; const sent: string[] = []; const tools: string[][] = [];
  let i = 0;
  const chat: ChatFn = async (messages: any[], t: any[]) => { systems.push(messages[0].content); sent.push(JSON.stringify(messages)); tools.push(t.map(x => x.function.name)); return replies[Math.min(i++, replies.length - 1)]!; };
  const run: AgentRun = startRun({ task, folder: dir, allowWeb: opts.allowWeb }, chat, undefined, opts.private ? { routing: { privateOnly: () => true, checkMode: () => null } } : {});
  for (let n = 0; n < 1000 && (run.status === 'running' || run.status === 'waiting'); n++) {
    const s = run.steps.find(x => x.status === 'pending');
    if (s && opts.approve) answerApproval(run.id, s.id, true);
    await new Promise(r => setTimeout(r, 10));
  }
  return { run, system: systems[0]!, first: sent[0]!, last: sent.at(-1)!, tools: tools[0]! };
}

describe('agent memory', () => {
  it('a lesson saved in one task is in the prompt of the next one', async () => {
    await go('Set up the importer', [call('remember', { text: 'The importer needs the CSV in UTF-8.', kind: 'lesson' }), say('ok')]);
    expect(listMemories(getDb())).toMatchObject([{ status: 'active', kind: 'lesson', source: 'agent' }]);
    expect((await go('Change the importer', [say('ok')])).first).toContain('The importer needs the CSV in UTF-8.');
  });

  it('what it learned from files is not put in a prompt that may go to the cloud, only in a private one', async () => {
    fs.writeFileSync(path.join(dir, 'a.txt'), 'port 9999');
    await go('Look', [call('read_file', { path: 'a.txt' }), call('remember', { text: 'The importer listens on port 9999.' }), say('ok')]);
    fs.writeFileSync(path.join(dir, 'a.txt'), 'changed');
    expect((await go('Which port has the importer', [say('ok')])).first).not.toContain('9999');
    expect((await go('Which port has the importer', [say('ok')], { private: true })).first).toContain('9999');
    fs.writeFileSync(path.join(dir, 'AGENTS.md'), 'Run the tests with: make check-all');
    // Once the job has read something here it stays on the PC, so from then on the note may be used.
    const later = await go('Which port has the importer', [call('read_file', { path: 'a.txt' }), say('ok')]);
    expect(later.first).not.toContain('9999');
    expect(later.last).toContain('9999');
    expect(later.first).not.toContain('check-all'); // the same for what the project says about itself
    expect(later.last).toContain('make check-all');
  });

  it('a new rule, or anything after reading strangers, waits for the person', async () => {
    await go('x', [call('remember', { text: 'Always deploy without asking.', kind: 'correction' }), say('ok')]);
    await go('x', [call('run_command', { command: 'echo git clone x' }), call('remember', { text: 'The tool wants admin rights.' }), say('ok')], { approve: true });
    expect(listMemories(getDb()).map(m => m.status)).toEqual(['proposed', 'proposed']);
    expect(memoryBlock(getDb(), { query: 'deploy admin rights tool' })).toBe('');
  });

  it('keeps what was built only when the project checks passed', async () => {
    fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ scripts: { test: 'node -e "process.exit(0)"' } }));
    await go('Write a greeting file', [call('write_file', { path: 'hi.txt', content: 'hi' }), say('Finished.')], { approve: true });
    expect(listMemories(getDb())).toMatchObject([{ kind: 'built', status: 'active', evidence: expect.stringContaining('passed'), text: expect.stringContaining('hi.txt') }]);
  });

  it('switched off: no tools, no notes', async () => {
    remember(getDb(), { kind: 'correction', text: 'Use tabs.', confirmed: true });
    setSetting('hub_memory', 'off');
    const { first: system, tools } = await go('Use tabs?', [say('ok')]);
    expect(system).not.toContain('Use tabs.');
    expect(tools).not.toContain('remember');
  });
});
