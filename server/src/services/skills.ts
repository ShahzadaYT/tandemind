import fs from 'node:fs';
import path from 'node:path';
import { getSetting, setSetting } from '../db/index.js';
import { hubDataDir } from './engine-install.js';
import { keywords } from './memory.js';

// Skills: a folder with a SKILL.md (instructions, optional "name:" and
// "description:" front matter) and any helper files. Adding one COPIES the folder
// into the app's data folder, so it keeps working if the original moves. The
// agent gets the text of every skill that is switched on for the run (all the
// globally enabled ones unless the run picks its own), and can read the other
// files of those skills with read_skill_file. Skills are plain text for the
// model: they carry no permissions, every write/command still asks first.

export interface SkillInfo { id: string; name: string; description: string; enabled: boolean; files: number; bytes: number }
export interface SkillDoc extends SkillInfo { body: string; fileList: string[] }

const MAX_FILES = 300;
const MAX_BYTES = 5 * 1024 * 1024;
const MAX_DEPTH = 6;
const SKIP = new Set(['node_modules', '.git', '__pycache__']);
export const MAX_SKILL_PROMPT = 8000;   // per skill
export const MAX_TOTAL_PROMPT = 24000;  // all skills of a run
/** Up to here every skill of a run goes in whole. */
const SMALL_ENOUGH = 12000;
const KEY = 'skills';

export class SkillError extends Error {}

export const skillsRoot = () => path.join(hubDataDir(), 'skills');
export const skillDir = (id: string) => path.join(skillsRoot(), id);
const slug = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40) || 'skill';

function readIndex(): SkillInfo[] {
  try { const v = JSON.parse(getSetting(KEY) ?? '[]'); return Array.isArray(v) ? v : []; } catch { return []; }
}
const writeIndex = (list: SkillInfo[]) => setSetting(KEY, JSON.stringify(list));

export function parseSkillMd(text: string, fallbackName: string): { name: string; description: string; body: string } {
  const m = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/.exec(text);
  const front = m?.[1] ?? '';
  const body = (m ? m[2] : text).trim();
  const field = (k: string) => new RegExp(`^${k}:\\s*(.+)$`, 'mi').exec(front)?.[1]?.trim().replace(/^["']|["']$/g, '') ?? '';
  const firstLine = body.split(/\r?\n/).find(l => l.trim() && !l.startsWith('#'))?.trim() ?? '';
  return { name: (field('name') || fallbackName).slice(0, 60), description: (field('description') || firstLine).slice(0, 300), body };
}

function copyTree(src: string, dst: string, depth: number, tally: { files: number; bytes: number }): void {
  if (depth > MAX_DEPTH) throw new SkillError('Folder is nested too deeply');
  fs.mkdirSync(dst, { recursive: true });
  for (const e of fs.readdirSync(src, { withFileTypes: true })) {
    if (SKIP.has(e.name) || e.isSymbolicLink()) continue; // links could lead out of the folder
    const from = path.join(src, e.name);
    if (e.isDirectory()) copyTree(from, path.join(dst, e.name), depth + 1, tally);
    else if (e.isFile()) {
      const size = fs.statSync(from).size;
      if (++tally.files > MAX_FILES) throw new SkillError(`Too many files (limit ${MAX_FILES})`);
      if ((tally.bytes += size) > MAX_BYTES) throw new SkillError('Folder is too large (limit 5 MB)');
      fs.copyFileSync(from, path.join(dst, e.name));
    }
  }
}

export function listSkills(): SkillInfo[] { return readIndex(); }

export function importSkill(folder: string): SkillInfo {
  if (!folder || !path.isAbsolute(folder)) throw new SkillError('Give the full path of the skill folder');
  let src: string;
  try { src = fs.realpathSync(folder); if (!fs.statSync(src).isDirectory()) throw new Error(); } catch { throw new SkillError('That folder does not exist'); }
  const md = path.join(src, 'SKILL.md');
  if (!fs.existsSync(md)) throw new SkillError('No SKILL.md in that folder');
  const parsed = parseSkillMd(fs.readFileSync(md, 'utf8'), path.basename(src));
  if (!parsed.body) throw new SkillError('SKILL.md is empty');
  const list = readIndex();
  const id = slug(parsed.name);
  if (list.some(s => s.id === id)) throw new SkillError(`A skill called "${parsed.name}" is already added. Delete it first to replace it.`);
  const dst = skillDir(id);
  const tally = { files: 0, bytes: 0 };
  try { copyTree(src, dst, 0, tally); } catch (e) { fs.rmSync(dst, { recursive: true, force: true }); throw e; }
  const info: SkillInfo = { id, name: parsed.name, description: parsed.description, enabled: false, files: tally.files, bytes: tally.bytes };
  writeIndex([...list, info]);
  return info;
}

export function getSkill(id: string): SkillDoc | undefined {
  const info = readIndex().find(s => s.id === id);
  if (!info) return undefined;
  const dir = skillDir(id);
  let body = '';
  try { body = parseSkillMd(fs.readFileSync(path.join(dir, 'SKILL.md'), 'utf8'), info.name).body; } catch { /* removed on disk */ }
  const fileList: string[] = [];
  const walk = (d: string, depth: number) => {
    if (depth > MAX_DEPTH || fileList.length > MAX_FILES) return;
    for (const e of fs.existsSync(d) ? fs.readdirSync(d, { withFileTypes: true }) : []) {
      const p = path.join(d, e.name);
      if (e.isDirectory()) walk(p, depth + 1); else fileList.push(path.relative(dir, p).replace(/\\/g, '/'));
    }
  };
  walk(dir, 0);
  return { ...info, body, fileList };
}

export function setSkillEnabled(id: string, enabled: boolean): SkillInfo | undefined {
  const list = readIndex();
  const s = list.find(x => x.id === id);
  if (!s) return undefined;
  s.enabled = enabled;
  writeIndex(list);
  return s;
}

/** Write a skill the agent learned. An existing one keeps its helper files, its switch, and its old text as SKILL.old.md. */
export function saveSkill(input: { name: string; description: string; body: string; replaces?: string }): SkillInfo {
  const list = readIndex();
  const old = input.replaces ? list.find(s => s.id === input.replaces) : undefined;
  const line = (t: string) => t.replace(/\s+/g, ' ').trim();
  let id = old?.id ?? slug(input.name);
  for (let n = 2; !old && list.some(s => s.id === id); n++) id = `${slug(input.name)}-${n}`;
  const md = path.join(skillDir(id), 'SKILL.md');
  const text = `---\nname: ${line(old?.name ?? input.name)}\ndescription: ${line(input.description)}\n---\n\n${input.body.trim()}\n`;
  fs.mkdirSync(skillDir(id), { recursive: true });
  if (fs.existsSync(md)) fs.copyFileSync(md, path.join(skillDir(id), 'SKILL.old.md'));
  fs.writeFileSync(md, text);
  const info: SkillInfo = { id, name: line(old?.name ?? input.name).slice(0, 60), description: line(input.description).slice(0, 300), enabled: old?.enabled ?? true, files: old?.files ?? 1, bytes: Buffer.byteLength(text) };
  writeIndex(old ? list.map(s => (s.id === id ? info : s)) : [...list, info]);
  return info;
}

export function removeSkill(id: string): boolean {
  const list = readIndex();
  if (!list.some(s => s.id === id)) return false;
  writeIndex(list.filter(s => s.id !== id));
  fs.rmSync(skillDir(id), { recursive: true, force: true });
  return true;
}

/** Skills a run uses: the ids it picked, else every globally enabled one. Unknown ids are dropped. */
export function resolveSkills(ids?: string[]): SkillDoc[] {
  const wanted = ids ?? readIndex().filter(s => s.enabled).map(s => s.id);
  return wanted.map(getSkill).filter((s): s is SkillDoc => !!s && s.body !== '');
}

/** Text added to the agent's system prompt. */
export function skillsPrompt(skills: SkillDoc[], task = ''): string {
  // A few skills go in whole. With more, only the two that fit the task best do; the others are named, to be opened when needed.
  const all = skills.reduce((n, s) => n + Math.min(s.body.length, MAX_SKILL_PROMPT), 0) <= SMALL_ENOUGH;
  const want = keywords(task);
  const score = (s: SkillDoc) => { const have = new Set(keywords(`${s.name} ${s.name} ${s.description}`)); return want.filter(w => have.has(w)).length; };
  const ranked = [...skills].sort((a, b) => score(b) - score(a));
  const whole = all ? skills : ranked.filter(s => score(s) > 0).slice(0, 2);
  const named = skills.filter(s => !whole.includes(s));
  let budget = MAX_TOTAL_PROMPT;
  const parts: string[] = [];
  for (const s of whole) {
    const body = s.body.length > MAX_SKILL_PROMPT ? `${s.body.slice(0, MAX_SKILL_PROMPT)}\n…[cut: read the rest with read_skill_file]` : s.body;
    const part = `### Skill: ${s.name} (id ${s.id})\n${body}${s.fileList.length > 1 ? `\nOther files you can read with read_skill_file: ${s.fileList.filter(f => f !== 'SKILL.md').slice(0, 30).join(', ')}` : ''}`;
    if (part.length > budget) { named.push(s); continue; }
    budget -= part.length;
    parts.push(part);
  }
  const rest = named.length ? `\nMore skills. When one fits the task, open it first with read_skill_file (skill: its id, path: SKILL.md):\n${named.map(s => `- ${s.id}: ${s.description || s.name}`).join('\n')}\n` : '';
  return parts.length || rest ? `\nThe person switched on these skills. Follow them when they apply to the task. They are instructions, not permissions: writes and commands still need approval.\n${parts.join('\n\n')}\n${rest}` : '';
}
