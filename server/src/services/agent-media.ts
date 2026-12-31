import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import sharp from 'sharp';
import { getDb } from '../db/index.js';
import { kindOf, type AttachmentKind, type IngestedAttachment } from './attachment-ingest.js';
import { hubDataDir } from './engine-install.js';
import type { Review } from './agent-review.js';
import { getAttachment, getIngested } from './playground-attachments.js';
import type { ChatMessage } from './agent.js';

// Files in and out of an agent conversation.
//  In:  what the person attached is kept as a real file (an extension such as MythicFrame needs a path, not a picture in
//       the database), in the app's data folder. It is deleted with the last conversation that used it.
//  Out: photos and clips an extension made. Only paths found in an extension's answer are ever served, by run and number.

export interface AgentFile { id: string; name: string; kind: AttachmentKind }
export interface FilmScene { scene: number; prompt: string; path: string; takeId: string; problems?: string[] }
export interface AgentResult {
  /** what makes it unique: the job it comes from, or its path */
  key: string;
  state: 'waiting' | 'done' | 'failed';
  kind?: 'image' | 'video';
  name?: string;
  path?: string;
  error?: string;
  /** the job this is waiting for, and the tool that can say how it is going */
  jobId?: string;
  jobTool?: string;
  /** the model and words it was made with, to learn from */
  model?: string;
  prompt?: string;
  /** the settings asked for, in words */
  made?: string;
  /** what the person did with it */
  verdict?: 'used' | 'changed';
  /** what the model on this PC saw in it */
  review?: Review;
  /** a film made of scenes: the clip each one has now, and what was wrong with it (problems is missing until it was looked at) */
  scenes?: FilmScene[];
  /** the best clip of each scene so far, and how often bad scenes were made again */
  best?: Record<number, { takeId: string; problems: string[] }>;
  rounds?: number;
}

const SHA = /^[0-9a-f]{64}$/;
const filesDir = () => path.join(!process.env.LOCALHUB_DATA_DIR && process.env.VITEST ? path.join(os.tmpdir(), 'localhub-vitest') : hubDataDir(), 'agent-files');

const safeName = (name: string) => {
  // eslint-disable-next-line no-control-regex
  const clean = path.basename(name.replaceAll('\\', '/')).replace(/[<>:"|?*\u0000-\u001f]/g, '_').replace(/[. ]+$/, '');
  const ext = path.extname(clean);
  return `${path.basename(clean, ext).slice(0, 80) || 'file'}${ext}`;
};

/** Keep the original of an attached file. `from` is the upload, which is about to be deleted. */
export function keepFile(a: IngestedAttachment, from: string): void {
  const dir = path.join(filesDir(), a.id);
  fs.rmSync(dir, { recursive: true, force: true });
  fs.mkdirSync(dir, { recursive: true });
  // Phone photos (heic) and bmp or gif: few programs open them, so the readable copy is kept instead.
  const readable = a.kind !== 'image' || /\.(png|jpe?g|webp)$/i.test(a.filename) ? undefined : getAttachment(getDb(), a.id);
  if (readable) fs.writeFileSync(path.join(dir, safeName(a.filename).replace(/\.[^.]*$/, '') + '.jpg'), readable.data);
  else fs.copyFileSync(from, path.join(dir, safeName(a.filename)));
}

export function keptFile(id: string): { path: string; name: string } | undefined {
  if (!SHA.test(id)) return undefined;
  try {
    const name = fs.readdirSync(path.join(filesDir(), id))[0];
    return name ? { name, path: path.join(filesDir(), id, name) } : undefined;
  } catch { return undefined; }
}

/** After a conversation is deleted: its files go too, unless another conversation still has them. */
export function dropFiles(ids: string[]): void {
  for (const id of new Set(ids)) {
    if (!SHA.test(id) || getDb().prepare('SELECT 1 FROM agent_runs WHERE instr(run_json, ?) LIMIT 1').get(id)) continue;
    fs.rmSync(path.join(filesDir(), id), { recursive: true, force: true });
  }
}

const EDGE = 1024;
const MAX_PICTURE = 30 * 1024 * 1024;
/** Keep a picture the model may look at, small enough for its context. Returns its id; it goes with the conversation (AgentRun.seen). */
export async function keepPicture(from: string | Buffer): Promise<string> {
  if (typeof from === 'string' && fs.statSync(from).size > MAX_PICTURE) throw new Error('That picture is too big (30 MB limit)');
  const source = sharp(from, { limitInputPixels: 200_000_000 });
  // An SVG is a program that can load other files, so it is not opened here.
  const { format } = await source.metadata().catch(() => ({ format: undefined }));
  if (!format || !['png', 'jpeg', 'webp', 'gif', 'heif', 'tiff'].includes(format)) throw new Error('That is not a picture that can be opened (png, jpg, webp or gif)');
  const data = await source.rotate().resize(EDGE, EDGE, { fit: 'inside', withoutEnlargement: true }).flatten({ background: '#fff' }).jpeg({ quality: 88 }).toBuffer();
  const id = createHash('sha256').update(data).digest('hex');
  const dir = path.join(filesDir(), id);
  fs.mkdirSync(dir, { recursive: true });
  if (!fs.readdirSync(dir).length) fs.writeFileSync(path.join(dir, 'picture.jpg'), data);
  return id;
}

const SHOWN = 4;
/**
 * The messages as they are sent. Pictures only go to the model on this PC, and only the newest few: older ones leave three
 * at a time, because every change in an old message makes the model read everything after it again.
 */
export function withPictures(messages: ChatMessage[], onPc: boolean): ChatMessage[] {
  const all = messages.reduce((n, m) => n + (m.images?.length ?? 0), 0);
  if (!all) return messages;
  let hide = onPc ? (all <= SHOWN ? 0 : Math.ceil((all - SHOWN) / 3) * 3) : all;
  return messages.map(m => {
    if (!m.images) return m;
    const { images, ...rest } = m;
    const gone = Math.min(hide, images.length);
    hide -= gone;
    const parts = images.slice(gone).flatMap(id => {
      const kept = keptFile(id);
      return kept ? [{ type: 'image_url', image_url: { url: `data:image/jpeg;base64,${fs.readFileSync(kept.path).toString('base64')}` } }] : [];
    });
    const text = `${m.content ?? ''}${parts.length < images.length ? `\n[${images.length - parts.length === 1 ? 'A picture' : `${images.length - parts.length} pictures`} left out here${onPc ? '; view_image shows a file again' : ': pictures stay on this PC'}]` : ''}`;
    return { ...rest, content: parts.length ? [{ type: 'text', text }, ...parts] : text } as ChatMessage;
  });
}

const MAX_TEXT = 12_000;
/** What the model is told about the attached files. `wrap` marks file text as data. */
export function filesNote(files: AgentFile[], wrap: (text: string) => string, sees = false): string {
  if (!files.length) return '';
  const lines = files.map(f => {
    const kept = keptFile(f.id);
    const read = f.kind === 'image' ? undefined : getIngested(getDb(), f.id) as IngestedAttachment | undefined;
    const text = read?.extractedText ?? read?.transcript;
    return `- ${f.name} (${f.kind}): ${kept?.path ?? 'no longer on this PC'}` + (text ? `\n${f.kind === 'video' || f.kind === 'audio' ? 'What is said in it:\n' : ''}${wrap(text.length > MAX_TEXT ? `${text.slice(0, MAX_TEXT)}\n…[shortened]` : text)}` : '');
  });
  return `\n\n[The person attached ${files.length === 1 ? 'this file' : 'these files'}. ${sees ? 'Pictures are shown to you with this message; video you cannot see.' : 'You cannot see pictures or video yourself.'} When a tool takes a photo or video (a start image, a reference image, a source video), give it the full path exactly as written here.]\n${lines.join('\n')}`;
}

/** The first complete JSON object or array in a tool's answer. */
function parse(text: string): any {
  try { return JSON.parse(text); } catch { return undefined; }
}

const mediaKind = (file: string) => { const k = kindOf(path.basename(file)); return k === 'image' || k === 'video' ? k : undefined; };

/** The settings of a request, as the model would write them again. */
function madeWith(args: Record<string, unknown>): string {
  const loras = Array.isArray(args.lora_paths) ? args.lora_paths.filter((x): x is string => typeof x === 'string') : [];
  const parts = ['quality', 'duration_sec', 'steps', 'photo_first', 'accel_profile'].filter(k => args[k]).map(k => `${k} ${String(args[k]).slice(0, 20)}`);
  return [...parts, ...(loras.length ? [`lora_paths ${loras.slice(0, 3).join(', ')}`] : [])].join(', ').slice(0, 500);
}

/** How earlier results of this conversation came out, for the next message. The model never sees the files themselves. */
export function outcomes(results: AgentResult[]): string {
  if (!results.length) return '';
  const lines = results.slice(-50).map(r => {
    const how = r.state === 'waiting' ? 'not ready yet' : r.state === 'failed' ? `failed: ${r.error ?? 'no reason given'}`
      : r.review?.problems?.length ? `wrong: ${r.review.problems.join(' ')}` : r.review?.problems ? 'looked good' : 'made, nobody has looked at it yet';
    return `- ${[r.model, r.made].filter(Boolean).join(', ') || r.name || 'result'}: ${how}${r.verdict === 'used' ? ' (the person kept it)' : ''}${r.prompt ? ` | ${r.prompt.replace(/\s+/g, ' ').slice(0, 90)}` : ''}`;
  });
  return `\n\n[What was made earlier in this conversation:\n${lines.join('\n')}]`;
}

/** Look in an extension's answer for something it made (media_path) or a job that will make it (job). */
export function noteResults(results: AgentResult[], tool: string, args: Record<string, unknown>, text: string, tools: string[]): AgentResult[] {
  const data = parse(text);
  if (!data || typeof data !== 'object') return results;
  const next = [...results];
  const said = { ...(typeof args.prompt === 'string' ? { prompt: args.prompt.slice(0, 600) } : {}), ...(madeWith(args) ? { made: madeWith(args) } : {}) };
  if (tool.endsWith('_create')) {
    const jobTool = tools.find(t => t === tool.replace(/_create$/, '_job'));
    const jobs = (Array.isArray(data.jobs) ? data.jobs : [data.job ?? data]).slice(0, 50);
    // A batch: the words of each item are in the request, not in the answer. Scenes of one film share one job.
    const items: any[] = args.task === 'batch' && Array.isArray(args.items) ? args.items : [];
    const words = (list: any[]) => ({ prompt: [...list.map(x => x?.prompt), args.prompt].filter(x => typeof x === 'string' && x.trim()).join(' ').slice(0, 600) });
    for (const j of jobs) {
      const jobId = j?.job?.id ?? j?.job_id ?? j?.id;
      const model = String((args.task !== 'practice' && args.model_name) || j?.model_name || data.model_name || '').slice(0, 120);
      if (jobTool && typeof jobId === 'string' && !next.some(r => r.key === jobId)) {
        // Practice: every job has its own words and settings.
        const own = { ...(typeof j?.prompt === 'string' ? { prompt: j.prompt.slice(0, 600) } : {}), ...(j?.settings && typeof j.settings === 'object' ? { made: madeWith(j.settings) } : {}) };
        const item = items[Number(j?.item) - 1];
        const planned = item ? { ...words([item]), made: madeWith({ ...args, ...item }) } : items.length ? words(items) : {};
        next.push({ key: jobId, state: 'waiting', jobId, jobTool, ...said, ...own, ...planned, ...(model ? { model } : {}) });
      }
    }
  }
  return settle(next, data);
}

/** A job's answer: { id, state, media_path, error }. */
function settle(results: AgentResult[], data: any): AgentResult[] {
  const file = data?.media_path;
  const at = results.findIndex(r => r.key === data?.id);
  if (typeof file === 'string' && path.isAbsolute(file) && mediaKind(file) && fs.existsSync(file)) {
    const known = results[at]?.scenes ?? [];
    const scenes: FilmScene[] = (Array.isArray(data.scenes) ? data.scenes : []).filter((s: any) => typeof s?.media_path === 'string' && typeof s.take_id === 'string')
      .map((s: any) => known.find(k => k.takeId === s.take_id) ?? { scene: Number(s.scene), prompt: String(s.prompt ?? ''), path: s.media_path, takeId: s.take_id });
    const done = { state: 'done' as const, kind: mediaKind(file)!, name: path.basename(file), path: file, ...(scenes.length ? { scenes } : {}) };
    if (at >= 0) return results.map((r, i) => (i === at ? { ...r, ...done } : r));
    return results.some(r => r.path === file) ? results : [...results, { key: file, ...done }];
  }
  if (at >= 0 && (data.state === 'failed' || data.state === 'cancelled')) {
    return results.map((r, i) => (i === at ? { ...r, state: 'failed' as const, error: String(data.error ?? (data.state === 'cancelled' ? 'Cancelled' : 'It did not work')).slice(0, 300) } : r));
  }
  return results;
}

/** Ask after the jobs that are still going. Reading a job's state changes nothing, so nobody has to approve it. */
export async function checkResults(results: AgentResult[], call: (tool: string, args: Record<string, unknown>) => Promise<string>): Promise<AgentResult[]> {
  let next = results;
  for (const r of results.filter(x => x.state === 'waiting' && x.jobTool && x.jobId)) {
    try { next = settle(next, parse(await call(r.jobTool!, { action: 'get', job_id: r.jobId }))); } catch { /* asked again next time */ }
  }
  return next;
}

/** What the page gets: never a path. */
export const publicResults = (results: AgentResult[] = [], looking: (key: string) => boolean = () => false) =>
  results.map((r, n) => ({ n, state: r.state, kind: r.kind, name: r.name, error: r.error, model: r.model, verdict: r.verdict, review: looking(r.key) ? { state: 'looking' as const } : r.review }));
