import path from 'node:path';
import { getSetting, setSetting } from '../db/index.js';

// What the person allowed for good in one folder: one exact command, or changing its files. Never what reaches further
// than the folder: deleting, installing, publishing, the internet, or a command whose text does not show what will run.

export interface Allowed { id: number; folder: string; kind: 'command' | 'files'; command?: string; at: number }
type Ask = { tool?: string; args?: Record<string, unknown>; protected?: boolean };

const KEY = 'agent_allowed';
export function listAllowed(): Allowed[] { try { const v = JSON.parse(getSetting(KEY) ?? '[]'); return Array.isArray(v) ? v : []; } catch { return []; } }
export function removeAllowed(id: number): boolean {
  const all = listAllowed(), left = all.filter(a => a.id !== id);
  if (left.length === all.length) return false;
  setSetting(KEY, JSON.stringify(left));
  return true;
}

const FILES: ReadonlySet<string> = new Set(['write_file', 'edit_file', 'edit_lines']);
/** Programs whose plain runs stay inside the folder (Windows protection still holds them there). Anything else is asked about every time. */
const NEAR: ReadonlySet<string> = new Set('npm pnpm yarn node python python3 py pytest ruff mypy tsc eslint prettier vitest jest go cargo dotnet make cmake mvn gradle git cd'.split(' '));
/** Words that make such a program delete, install, publish, or run text given on the line. */
const FAR_WORDS = /^(install|i|add|ci|uninstall|remove|update|upgrade|publish|deploy|push|pull|clone|fetch|reset|clean|checkout|switch|restore|rebase|merge|commit|config|exec|dlx|x|pip|-c|-e|-p|--eval|--print)$/i;

/** The command as a rule, or null when it may not become one. */
export function lastingCommand(command: string): string | null {
  const cmd = command.trim().replace(/[ \t]+/g, ' ');
  // Text that the shell changes before it runs (variables, pipes, redirects) does not show what will happen.
  if (!cmd || cmd.length > 300 || /[|<>;`$%^!"'\r\n]/.test(cmd) || cmd.replace(/ && /g, ' ').includes('&')) return null;
  for (const part of cmd.split(' && ')) {
    const [program = '', ...rest] = part.split(' ');
    if (!NEAR.has(program.toLowerCase()) || rest.some(w => FAR_WORDS.test(w))) return null;
  }
  return cmd;
}

/** Hidden files and folders steer other programs (.git, .vscode, settings with keys), so those are always asked about. */
const plainFile = (p: unknown) => typeof p === 'string' && !!p && !p.split(/[\\/]+/).some(x => /^\.[^.]/.test(x));

/** What "always allow" would mean for this step; null when it cannot be allowed for good. */
export function couldAllow(step: Ask): { kind: Allowed['kind']; command?: string } | null {
  if (step.tool === 'run_command' && step.protected) { const command = lastingCommand(String(step.args?.command ?? '')); return command ? { kind: 'command', command } : null; }
  return FILES.has(step.tool ?? '') && plainFile(step.args?.path) ? { kind: 'files' } : null;
}

export function isAllowed(folder: string, step: Ask): boolean {
  const want = couldAllow(step);
  return !!want && listAllowed().some(a => a.kind === want.kind && a.command === want.command && path.relative(a.folder, folder) === '');
}

export function allowForGood(folder: string, step: Ask): boolean {
  const want = couldAllow(step);
  if (!want) return false;
  if (isAllowed(folder, step)) return true;
  const all = listAllowed();
  setSetting(KEY, JSON.stringify([...all, { id: Math.max(0, ...all.map(a => a.id)) + 1, folder, ...want, at: Date.now() }].slice(-200)));
  return true;
}
