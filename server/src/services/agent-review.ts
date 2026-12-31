import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { AgentResult } from './agent-media.js';
import { run } from './local-whisper.js';

// The local model looks at what it had made: a photo, or a few moments of a clip, next to the words it was made from.
// What it finds is shown under the result and goes into the advice for the next prompt (agent-studio.ts).

export interface Review { state: 'done'; problems?: string[]; advice?: string }
/** One question with pictures to a model on this PC. Never a cloud model: these are the person's own photos and clips. */
export type LookFn = (text: string, jpegs: Buffer[], signal: AbortSignal) => Promise<string>;

const MOMENTS = 5;
const SAFE = ['-v', 'error', '-nostdin', '-protocol_whitelist', 'file,pipe'];

async function pictures(file: string, video: boolean): Promise<Buffer[]> {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tandemind-look-'));
  try {
    let filter = "scale='min(1024,iw)':-2";
    if (video) {
      const seconds = Number(await run('ffprobe', ['-v', 'error', '-protocol_whitelist', 'file,pipe', '-show_entries', 'format=duration', '-of', 'csv=p=0', file], 20_000)) || 1;
      filter = `fps=${MOMENTS / seconds},scale='min(640,iw)':-2`;
    }
    await run('ffmpeg', [...SAFE, '-i', file, '-vf', filter, '-frames:v', String(video ? MOMENTS : 1), '-q:v', '3', path.join(dir, '%d.jpg')], 60_000);
    return fs.readdirSync(dir).sort().map(f => fs.readFileSync(path.join(dir, f)));
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
}

const question = (prompt: string, n: number) => `${n > 1 ? `These are ${n} moments, in order, from one clip` : 'This is a photo'} an AI made for this request:
<request>
${prompt}
</request>
Look for faults a normal viewer would notice at once:
- bodies: count the people and animals. Does each have the right number of heads, arms, hands and legs, each joined to its own body?
- the request: is somebody or something important missing, or doing something else?
- one picture: is it split into panels, although the request does not ask for that?
Do not mention matters of taste, small details, sound, or anything the request leaves open. Most pictures are fine, and then the list is empty.
Answer with JSON only: {"seen":"one sentence on what is there","problems":["short plain sentence"],"advice":"one sentence on what to write differently in the prompt, empty when there are no problems"}`;

export async function reviewResult(result: AgentResult, look: LookFn, signal: AbortSignal): Promise<Review | undefined> {
  if (!result.path || !result.prompt) return undefined;
  const shots = await pictures(result.path, result.kind === 'video');
  if (!shots.length) return undefined;
  // Now and then the model thinks out loud until its room is used up and never gives the answer: ask once more.
  const ask = async (): Promise<{ problems: unknown[]; advice?: unknown } | null> => {
    const said = await look(question(result.prompt!, shots.length), shots, signal);
    try {
      const data = JSON.parse(/\{[\s\S]*\}/.exec(said)?.[0] ?? 'null') as { problems?: unknown; advice?: unknown } | null;
      return data && Array.isArray(data.problems) ? { ...data, problems: data.problems } : null;
    } catch { return null; }
  };
  const data = await ask() ?? await ask();
  if (!data) return undefined;
  const line = (v: unknown) => (typeof v === 'string' ? v.replace(/\s+/g, ' ').trim().slice(0, 200) : '');
  const problems = data.problems.map(line).filter(Boolean).slice(0, 4);
  return { state: 'done', problems, ...(problems.length && line(data.advice) ? { advice: line(data.advice) } : {}) };
}

/** New words for a scene that came out wrong. The old words when the model gives nothing usable. */
export async function betterWords(prompt: string, problems: string[], look: LookFn, signal: AbortSignal): Promise<string> {
  const said = (await look(`This prompt was given to a video model:\n<prompt>\n${prompt}\n</prompt>\nThe clip came out wrong:\n${problems.map(p => `- ${p}`).join('\n')}\nWrite the whole prompt again so this does not happen. Say plainly what is to be seen, never what is not. Keep the people, clothes, place, camera and spoken words. Answer with the new prompt only.`, [], signal).catch(() => ''))
    .replace(/^[\s"`]+|[\s"`]+$/g, '').replace(/^prompt:\s*/i, '');
  return said.length >= 20 && said.length <= Math.max(1500, prompt.length * 2) ? said : prompt;
}

/** Asks this hub, on this PC only. */
export function localLook(baseUrl: string, apiKey: string): LookFn {
  return async (text, jpegs, signal) => {
    const res = await fetch(`${baseUrl}/v1/chat/completions`, {
      method: 'POST', signal,
      headers: { 'content-type': 'application/json', authorization: `Bearer ${apiKey}`, 'x-hub-purpose': 'agent', 'x-hub-mode': 'private' },
      body: JSON.stringify({ stream: false, max_tokens: 2500, messages: [{ role: 'user', content: [{ type: 'text', text }, ...jpegs.map(j => ({ type: 'image_url', image_url: { url: `data:image/jpeg;base64,${j.toString('base64')}` } }))] }] }),
    });
    const json = await res.json().catch(() => null) as { choices?: { message?: { content?: string } }[]; error?: { message?: string } } | null;
    if (!res.ok) throw new Error(json?.error?.message ?? `HTTP ${res.status}`);
    return json?.choices?.[0]?.message?.content ?? '';
  };
}
