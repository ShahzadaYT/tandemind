import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { readProgram, startProgram, stopProgram, stopPrograms } from '../../services/agent-programs.js';

// Programs the agent leaves running while it goes on: a dev server, a watcher.
let dir: string;
const owner = 'run-1';
const start = (file: string, code: string) => { fs.writeFileSync(path.join(dir, file), code); return startProgram(owner, { command: `node ${file}`, cwd: dir, env: process.env }); };
beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), 'programs-')); });
afterEach(async () => { await stopPrograms(owner); await stopPrograms('run-2'); fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); });

describe('background programs', () => {
  it('waits for a line, gives only what is new, and stops the whole program', async () => {
    const p = await start('a.js', `console.log('ready on 1'); setTimeout(() => console.log('second'), 700); setInterval(() => {}, 1000);`);
    const first = await readProgram(owner, p.id, { waitFor: 'ready', seconds: 10 });
    expect(first).toMatchObject({ running: true, found: true });
    expect(first.output).toContain('ready on 1');
    const next = await readProgram(owner, p.id, { waitFor: 'second', seconds: 10 });
    expect(next.output).toContain('second');
    expect(next.output).not.toContain('ready on 1');
    const end = await stopProgram(owner, p.id);
    expect(end.running).toBe(false);
    expect(() => process.kill(p.pid, 0)).toThrow();
  }, 30_000);

  it('says when it ended and how, without waiting for the time to pass', async () => {
    const p = await start('b.js', `console.error('no port'); process.exit(3);`);
    const at = Date.now();
    const r = await readProgram(owner, p.id, { waitFor: 'never printed', seconds: 20 });
    expect(r).toMatchObject({ running: false, found: false, exitCode: 3 });
    expect(r.output).toContain('no port');
    expect(Date.now() - at).toBeLessThan(10_000);
  }, 30_000);

  it('comes back when the time is over, and when the job is stopped', async () => {
    const p = await start('c.js', `setInterval(() => {}, 1000);`);
    expect(await readProgram(owner, p.id, { waitFor: 'x', seconds: 1 })).toMatchObject({ running: true, found: false, output: '' });
    const ctl = new AbortController();
    setTimeout(() => ctl.abort(), 200);
    const at = Date.now();
    await readProgram(owner, p.id, { waitFor: 'x', seconds: 20, signal: ctl.signal });
    expect(Date.now() - at).toBeLessThan(5000);
  }, 30_000);

  it('keeps the newest output of a program that prints without end', async () => {
    const p = await start('d.js', `for (let i = 0; i < 40000; i++) console.log('line ' + i); console.log('THE END'); setInterval(() => {}, 1000);`);
    const r = await readProgram(owner, p.id, { waitFor: 'THE END', seconds: 15 });
    expect(r.output).toContain('THE END');
    expect(r.output.length).toBeLessThanOrEqual(64 * 1024 + 200);
  }, 30_000);

  it('belongs to one job: others cannot see it, at most 4 at once, all end with the job, and what it held is released', async () => {
    const p = await start('e.js', `setInterval(() => {}, 1000);`);
    await expect(readProgram('run-2', p.id, {})).rejects.toThrow(/no program/i);
    await expect(stopProgram('run-2', p.id)).rejects.toThrow(/no program/i);
    let released = 0;
    const more = [];
    for (let i = 0; i < 3; i++) more.push(await startProgram(owner, { command: 'node e.js', cwd: dir, env: process.env, release: async () => { released++; } }));
    await expect(startProgram(owner, { command: 'node e.js', cwd: dir, env: process.env })).rejects.toThrow(/4 programs/);
    await stopPrograms(owner);
    for (const x of [p, ...more]) expect(() => process.kill(x.pid, 0)).toThrow();
    expect(released).toBe(3);
    await expect(readProgram(owner, p.id, {})).rejects.toThrow(/no program/i);
  }, 40_000);

  it('a wrong pattern is searched as plain text', async () => {
    const p = await start('f.js', `console.log('got (1'); setInterval(() => {}, 1000);`);
    expect((await readProgram(owner, p.id, { waitFor: '(1', seconds: 10 })).found).toBe(true);
  }, 30_000);
});
