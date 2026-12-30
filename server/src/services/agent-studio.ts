import type { getDb } from '../db/index.js';
import type { AgentRun } from './agent.js';
import { threadRuns } from './agent-store.js';
import { keywords } from './memory.js';

// Before the first photo or clip of a task is made: what the model needs to turn "what the person said" into a good
// request. Small models send the person's words straight on and skip any step that is only advice, so the first call is
// answered with this instead of being carried out. It never blocks: the next call goes to the person for approval.

type Db = ReturnType<typeof getDb>;
interface Lora { path: string; name: string; note?: string | null; steps?: number | null; purpose?: string; about?: string | null; adult_only?: boolean }
interface Choice { model_id?: string; name: string; architecture: string; kind: string; blocker: string | null; helper?: boolean; adult_only?: boolean; seconds?: number[] | null; clip_times?: { clip: number; steps: number; seconds: number }[] }
interface Quality { id: string; note?: string; seconds?: number[] }
/** Something that came out well, with the settings to make it that way again. */
interface Seen { text: string; prompt: string }
interface Good { model: string; prompt: string; made: string; kept: boolean }

const GOOD_AT: Record<string, string> = {
  'minimax-h3': 'people who speak, close faces, sound; can start from a photo or keep a person from reference photos',
  ltx: 'wide views, fast action and movement through a place, with sound',
  wan: 'short silent details: hands, objects, a door, a cup',
  'z-image': 'photos, fast',
  'qwen-image': 'photos that must keep a given face or body, and changing an existing photo',
  sensenova: 'detailed photos, and changing an existing photo',
  sdxl: 'quick simple photos',
};

/** How often the person kept what each model made, what they asked to change, and what the model on this PC saw wrong (newest first). */
export function pastWork(db: Db): { scores: Map<string, { used: number; changed: number }>; notes: string[]; checks: Map<string, { fine: number; wrong: number }>; seen: Seen[]; good: Good[]; failed: Map<string, string> } {
  /** The last try of a model, when that one broke. */
  const failed = new Map<string, string>();
  const tried = new Set<string>();
  const good: Good[] = [];
  const checks = new Map<string, { fine: number; wrong: number }>();
  const seen: Seen[] = [];
  const scores = new Map<string, { used: number; changed: number }>();
  const notes: string[] = [];
  const rows = db.prepare(`SELECT run_json FROM agent_runs WHERE instr(run_json, '"verdict":') OR instr(run_json, '"problems":') OR instr(run_json, '"state":"failed"') ORDER BY created_at_ms DESC LIMIT 80`).all() as { run_json: string }[];
  for (const row of rows) {
    const run = JSON.parse(row.run_json) as AgentRun;
    for (const r of run.results ?? []) {
      if (r.model && r.state !== 'waiting' && !tried.has(r.model) && !/cancel/i.test(r.error ?? '')) {
        tried.add(r.model);
        if (r.state === 'failed') failed.set(r.model, (r.error ?? '').replace(/\s+/g, ' ').slice(0, 140));
      }
      // What the person kept was good enough, whatever the check said.
      const problems = r.verdict === 'used' ? [] : r.review?.problems;
      if (problems && r.model) {
        const c = checks.get(r.model) ?? { fine: 0, wrong: 0 };
        c[problems.length ? 'wrong' : 'fine']++;
        checks.set(r.model, c);
      }
      if (problems?.length) seen.push({ prompt: r.prompt ?? '', text: `${r.model ? `${r.model}: ` : ''}${problems.join(' ')}${r.review?.advice ? ` Next time: ${r.review.advice}` : ''}` });
      if (r.model && r.prompt && r.state === 'done' && (r.verdict === 'used' || (!r.verdict && problems && !problems.length))) good.push({ model: r.model, prompt: r.prompt, made: r.made ?? '', kept: r.verdict === 'used' });
      if (!r.verdict) continue;
      if (r.model) {
        const s = scores.get(r.model) ?? { used: 0, changed: 0 };
        s[r.verdict]++;
        scores.set(r.model, s);
      }
    }
    // What was wrong with it is what the person wrote next.
    if (notes.length < 5 && run.results?.some(r => r.verdict === 'changed') && run.root) {
      const next = threadRuns(run.root).find(x => x.createdAt > run.createdAt);
      if (next) notes.push(next.task.replace(/\s+/g, ' ').slice(0, 160));
    }
  }
  return { scores, notes, checks, seen, good, failed };
}

/** How many words of this scene an earlier one had too. */
const shared = (prompt: string, earlier: string) => { const have = new Set(keywords(earlier)); return keywords(prompt).filter(w => have.has(w)).length; };

/** Earlier results for a scene like this one: at least three of its words, or half of a short one. The ones the person kept come first. */
function likeThis(good: Good[], prompt: string): Good[] {
  return good.map(g => ({ g, n: shared(prompt, g.prompt) })).filter(x => x.n >= Math.min(3, Math.max(1, keywords(prompt).length / 2)))
    .sort((a, b) => Number(b.g.kept) - Number(a.g.kept) || b.n - a.n).slice(0, 3).map(x => x.g);
}

/** What a clip of about this length really took on this PC. */
function timeFor(c: Choice, seconds: number): string {
  const times = c.clip_times ?? [];
  if (!times.length) return c.seconds ? ` (${c.seconds[0]} to ${c.seconds[1]} s to make)` : '';
  const near = Math.min(...times.map(t => Math.abs(t.clip - seconds)));
  const [first, ...rest] = times.filter(t => Math.abs(t.clip - seconds) === near);
  const all = [first!, ...rest].filter(t => t.clip === first!.clip).map(t => t.seconds);
  const [lo, hi] = [Math.min(...all), Math.max(...all)];
  return ` (a clip of ${first!.clip} s took ${lo === hi ? lo : `${lo} to ${hi}`} s to make)`;
}

/** The LoRAs that fit a model and say what they are for (speed ones are chosen by the quality setting). The model cannot tell from a file name which model one belongs to. */
function addOns(fits: Lora[]): string {
  const known = fits.filter(l => !l.note && l.purpose && l.purpose !== 'Other' && !l.purpose.startsWith('Speed') && !l.adult_only && !/nsfw|uncensored/i.test(l.name)).slice(0, 8);
  return known.map(l => `\n    LoRA ${l.path} (${l.purpose}${l.steps ? `, ${l.steps} steps` : ''}${l.about ? `: ${l.about}` : ''})`).join('');
}

export function studioBrief(modelsJson: string, args: Record<string, unknown>, past: ReturnType<typeof pastWork> | null, showNotes: boolean): string {
  let choices: Choice[] = [];
  let loras: Record<string, Lora[]> = {};
  let qualities: Record<string, Quality[]> = {};
  try { ({ choices = [], loras = {}, qualities = {} } = JSON.parse(modelsJson) as { choices?: Choice[]; loras?: Record<string, Lora[]>; qualities?: Record<string, Quality[]> }); } catch { /* the advice still helps without the list */ }
  const photo = args.task === 't2i' || args.task === 'batch_4x';
  const seconds = Number(args.duration_sec) || 5;
  const levels = (qualities[photo ? 'photo' : 'video'] ?? []).map(q => `"${q.id}"${q.note ? `: ${q.note.replace(/^./, x => x.toLowerCase())}` : ''}`);
  const again = past ? likeThis(past.good, String(args.prompt ?? '')) : [];
  // Mistakes in a scene like this one first, then the newest.
  const wrong = past ? past.seen.map(x => ({ x, n: shared(String(args.prompt ?? ''), x.prompt) })).sort((a, b) => b.n - a.n).slice(0, 5).map(y => y.x.text) : [];
  const lines = choices
    .filter(c => !c.blocker && !c.helper && !c.adult_only && c.kind === (photo ? 'photo' : 'video'))
    .map(c => {
      const s = past?.scores.get(c.name);
      const k = past?.checks.get(c.name);
      return `- ${c.name}: ${GOOD_AT[c.architecture] ?? c.architecture}${s ? ` (the person kept ${s.used} of ${s.used + s.changed} results)` : ''}${k ? ` (${k.fine} of ${k.fine + k.wrong} had no visible mistakes)` : ''}${timeFor(c, seconds)}${past?.failed.has(c.name) ? ` (its last try failed${past.failed.get(c.name) ? `: ${past.failed.get(c.name)}` : ''}; choose another one if you can)` : ''}`
        + addOns(loras[c.model_id ?? ''] ?? []);
    });
  return [
    'Not sent yet. Improve the request first, then call this tool again. The person sees it and decides.',
    '1. Prompt: keep everything the person asked for (who, what they do, objects, spoken words) and change none of it. Add only what they left out: the place, the light, how close the camera is' + (photo ? '.' : ' and one camera move, and the sounds. A clip of 5 seconds has room for one action.') + ' Write plain sentences about what can be seen' + (photo ? '' : ' or heard') + ', no feelings. Speech: who says it, then the words in quotation marks. Name a saved character as @Name and do not describe their looks again.',
    lines.length
      ? `2. Model: pick the one that suits this scene and pass its name as model_name. If the person named a model, keep theirs. A LoRA is listed under the only model it works with: pass its path in lora_paths when this scene clearly needs what it does, otherwise leave lora_paths out.\n${lines.join('\n')}`
      : '2. Model: leave model_name out unless the person named one.',
    ...(levels.length ? [`3. Settings: pass quality and leave steps, accel_profile and hires_fix out, then the tested settings are used. ${levels.join('. ')}.`] : []),
    ...(!photo ? ['4. Length: a clip is 1 to 8 seconds, longer ones take far more time. When the person wants a longer video, up to 5 minutes, do not make clips one by one: pass the full length as duration_sec with the whole story in prompt, and leave model_name out. It is written as scenes, made as short clips and joined. To try something new or difficult, make 1 second first and look at it.'] : []),
    ...(showNotes && again.length ? [`5. Came out well for a scene like this. Start from the same model and settings unless this scene needs something else:\n${again.map(g => `- ${g.model}${g.made ? `, ${g.made}` : ''}${g.kept ? ' (the person kept it)' : ''}: ${g.prompt.replace(/\s+/g, ' ').slice(0, 220)}`).join('\n')}`] : []),
    ...(showNotes && past?.notes.length ? [`6. What the person asked to change in earlier results. Avoid the same mistakes when they fit this scene:\n${past.notes.map(n => `- ${n}`).join('\n')}`] : []),
    ...(showNotes && wrong.length ? [`7. Mistakes you saw when you looked at earlier results. Write this prompt so that they do not happen again, where they fit this scene:\n${wrong.map(n => `- ${n}`).join('\n')}`] : []),
    'In the same reply as the call, tell the person in one or two short sentences what you added and why you chose this model.',
  ].join('\n');
}
