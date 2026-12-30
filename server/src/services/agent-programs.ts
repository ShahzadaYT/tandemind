import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { once } from 'node:events';

/** Programs an agent leaves running while it goes on: a dev server, a watcher. */

const MAX_RUNNING = 4;
const KEEP = 64 * 1024;
const win = process.platform === 'win32';

interface Program {
  owner: string;
  child?: ChildProcess;
  /** Output nobody has read yet. */
  out: string;
  ended: boolean;
  exitCode: number | null;
  /** Settles when the program is gone, its output is in and what it held is released. */
  done: Promise<void>;
  /** Readers waiting for news. */
  wake: Set<() => void>;
}

const programs = new Map<string, Program>();
let lastId = 0;
let exitHooked = false;

const taskkill = (pid: number) => ['/pid', String(pid), '/t', '/f'];

/** Elsewhere than Windows the program leads its own group, so the group is the whole tree. */
function killGroup(pid: number) {
  try { process.kill(-pid, 'SIGKILL'); } catch { /* gone */ }
}

function killAllNow() {
  for (const { child, ended } of programs.values()) {
    if (ended || !child?.pid) continue;
    if (!win) killGroup(child.pid);
    // Once it has exited, Windows may give its number to another program.
    else if (child.exitCode === null) spawnSync('taskkill', taskkill(child.pid), { stdio: 'ignore', windowsHide: true });
  }
}

export async function startProgram(owner: string, o: { command: string; cwd: string; env: NodeJS.ProcessEnv; file?: string; release?: () => Promise<void> }): Promise<{ id: string; pid: number }> {
  // A failed release must not take the server down or leave a stop waiting.
  const release = async () => { try { await o.release?.(); } catch (e) { console.error('Could not release a program:', e); } };
  let finish!: () => void;
  const p: Program = { owner, out: '', ended: false, exitCode: null, wake: new Set(), done: new Promise<void>(r => { finish = r; }) };
  const id = `p${++lastId}`;
  try {
    if ([...programs.values()].filter(x => x.owner === owner && !x.ended).length >= MAX_RUNNING) {
      throw new Error(`There are already ${MAX_RUNNING} programs running. Stop one first.`);
    }
    const options = { cwd: o.cwd, env: o.env, stdio: ['ignore', 'pipe', 'pipe'] as ['ignore', 'pipe', 'pipe'], windowsHide: true, detached: !win };
    const child = o.file ? spawn(o.file, [], options) : spawn(o.command, { ...options, shell: true });
    p.child = child;
    // Counted from here on, so starts made at the same moment cannot pass the limit together.
    programs.set(id, p);
    if (!exitHooked) { exitHooked = true; process.on('exit', killAllNow); }
    const take = (text: string) => { p.out = (p.out + text).slice(-KEEP); p.wake.forEach(f => f()); };
    child.stdout.setEncoding('utf8').on('data', take);
    child.stderr.setEncoding('utf8').on('data', take);
    const started = once(child, 'spawn');
    // 'close', not 'exit': only then is all output in.
    child.on('close', code => {
      p.ended = true;
      p.exitCode = code;
      void release().then(() => { finish(); p.wake.forEach(f => f()); });
    });
    await started;
    child.on('error', e => take(String(e)));
    return { id, pid: child.pid! };
  } catch (e) {
    programs.delete(id);
    // A spawned child that failed still closes, and releases there.
    if (p.child) await p.done;
    else await release();
    throw e;
  }
}

function find(owner: string, id: string): Program {
  const p = programs.get(id);
  if (p?.owner !== owner) throw new Error(`There is no program ${id} here.`);
  return p;
}

/** Plain words, with | between alternatives. No patterns: a clumsy one from a model could keep the whole server busy. */
function finder(text: string): (out: string) => boolean {
  const any = [text, ...text.split('|')].map(t => t.trim().toLowerCase()).filter(Boolean);
  return out => { const low = out.toLowerCase(); return any.some(t => low.includes(t)); };
}

function report(p: Program, found: boolean) {
  const output = p.out;
  p.out = '';
  return { output, running: !p.ended, found, exitCode: p.exitCode };
}

export async function readProgram(owner: string, id: string, o: { waitFor?: string; seconds?: number; signal?: AbortSignal }): Promise<{ output: string; running: boolean; found: boolean; exitCode: number | null }> {
  const p = find(owner, id);
  const want = o.waitFor ? finder(o.waitFor) : null;
  const seconds = Math.min(Math.max(o.seconds ?? (want ? 10 : 0), 0), 120);
  const found = () => !!want?.(p.out);
  if (seconds && !o.signal?.aborted && !found()) {
    let over!: () => void;
    const waited = new Promise<void>(r => { over = r; });
    const check = () => { if (p.ended || found()) over(); };
    const timer = setTimeout(over, seconds * 1000);
    o.signal?.addEventListener('abort', over, { once: true });
    p.wake.add(check);
    // It may have ended before anyone was listening.
    if (p.ended) void p.done.then(over);
    await waited;
    clearTimeout(timer);
    o.signal?.removeEventListener('abort', over);
    p.wake.delete(check);
  }
  return report(p, found());
}

async function end(p: Program): Promise<void> {
  const child = p.child!;
  if (!p.ended && child.pid) {
    if (!win) killGroup(child.pid);
    else if (child.exitCode === null) await new Promise<void>(r => { spawn('taskkill', taskkill(child.pid!), { stdio: 'ignore', windowsHide: true }).on('error', () => { child.kill(); r(); }).on('close', () => r()); });
  }
  // Something that got away from the tree can hold the pipes open for ever.
  const timer = setTimeout(() => { child.stdout?.destroy(); child.stderr?.destroy(); }, 5000);
  await p.done;
  clearTimeout(timer);
}

export async function stopProgram(owner: string, id: string): Promise<{ output: string; running: boolean; found: boolean; exitCode: number | null }> {
  const p = find(owner, id);
  await end(p);
  return report(p, false);
}

export async function stopPrograms(owner: string): Promise<void> {
  await Promise.all([...programs].filter(([, p]) => p.owner === owner).map(async ([id, p]) => {
    await end(p);
    programs.delete(id);
  }));
}
