import type { AgentStep } from './agent.js';

// What the steps of a job really show, counted from what ran and not from what the model says about it.

export interface ProofLine { ok: boolean; text: string }
export interface Proof { lines: ProofLine[]; /** what the model should still show, in words for it */ gaps: string[] }

const WRITES = new Set(['write_file', 'edit_file', 'edit_lines']);
const CODE = /\.(py|js|mjs|cjs|ts|tsx|jsx|ps1|bat|cmd|sh|rb|go|rs|java|cs|php|html?|css|sql)$/i;
/** Commands that prove nothing about the work. */
const IDLE = /^\s*(cd\s+\S+\s*&&\s*)*(echo|cd|dir|ls|mkdir|md|copy|cp|git\s+(status|add|commit|log|init)|npm\s+(i|install|ci)|pip\s+install)\b/i;
const short = (s: string, n = 90) => { const one = s.replace(/\s+/g, ' ').trim(); return one.length > n ? `${one.slice(0, n)}…` : one; };
const norm = (p: unknown) => String(p ?? '').replace(/\\/g, '/').replace(/^\.\//, '');
/** "All tests pass", "I verified it": a claim that something ran. */
const CLAIMS = /\b(tests?|checks?|build)\b[^.\n]{0,30}\b(pass(es|ed)?|succeed(s|ed)?|green)\b|\b(i|have|was|were|been|and) (successfully )?(tested|verified)\b/i;
const HONEST = /\b(not|never|without|unable|untested|failed|fails|error)\b|n't\b/i;

/** `checked`: the project's own checks that ran at the end, with their outcome. */
export function proofOf(steps: AgentStep[], answer: string, checked?: { command: string; ok: boolean }): Proof {
  const lines: ProofLine[] = [], gaps: string[] = [];
  const tools = steps.filter(s => s.kind === 'tool' && (s.status === 'done' || s.status === 'failed'));
  const text = (s: AgentStep) => String(s.args?.command ?? '').trim();
  const commands = tools.filter(s => s.tool === 'run_command' && !IDLE.test(text(s)) && text(s) !== checked?.command);
  if (checked) lines.push({ ok: checked.ok, text: `${checked.ok ? 'Passed' : 'Failed'}: ${short(checked.command)}` });

  const lastWrite = new Map<string, number>();
  tools.forEach((s, i) => { if (WRITES.has(s.tool!) && s.status === 'done') lastWrite.set(norm(s.args?.path), i); });
  const shown: string[] = [], bare: string[] = [];
  for (const [file, at] of lastWrite) {
    const seen = checked?.ok || tools.slice(at + 1).some(s => s.status === 'done'
      && (s.tool === 'start_program' || commands.includes(s) || ((s.tool === 'read_file' || s.tool === 'view_image') && norm(s.args?.path).toLowerCase() === file.toLowerCase())));
    (seen ? shown : bare).push(file);
  }
  const good = commands.filter(s => s.status === 'done').at(-1);
  const last = commands.at(-1);
  if (!checked?.ok && good) lines.push({ ok: true, text: `Ran without an error: ${short(text(good))}` });
  if (!checked?.ok && last?.status === 'failed') lines.push({ ok: false, text: `Ended with an error: ${short(text(last))}` });
  const names = (l: string[]) => `${l.slice(0, 3).join(', ')}${l.length > 3 ? ` and ${l.length - 3} more` : ''}`;
  if (shown.length) lines.push({ ok: true, text: `Checked after the last change: ${names(shown)}` });
  if (bare.length) lines.push({ ok: false, text: `Not run or read back after the last change: ${names(bare)}` });

  // One plain text file needs no second look: writing it either worked or said so.
  if (bare.length >= 2 || bare.some(f => CODE.test(f))) gaps.push(`You changed ${names(bare)} and did not run or read it afterwards.`);
  if (CLAIMS.test(answer) && !HONEST.test(answer) && !checked?.ok) {
    if (!good) gaps.push('You say it was tested, but no test or program ran without an error in this job.');
    else if (last?.status === 'failed') gaps.push(`You say it works, but the last command ended with an error: ${short(text(last))}`);
  }
  return { lines, gaps };
}
