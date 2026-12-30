import { execFile } from 'node:child_process';
import path from 'node:path';
import { getSetting, setSetting } from '../db/index.js';

// Is another program doing heavy work on the graphics card? A render or a game that shares the card with the model makes
// both several times slower. This file only looks and decides; services/engine.ts makes room and brings the model back.

export interface CardUser { pid: number; name: string; /** share of the card's computing time, 0 to 100 */ load: number; /** only computes, draws no window: a render program, not a desktop app */ compute?: boolean }
export interface CardReading { users: CardUser[]; /** card memory held by everything except our model */ othersMiB: number; freeMiB: number }
export interface Guest { pid: number; name: string; since: number }

/** Busy enough to get in the way. Calm must be clearly lower, or a program near the line would switch us on and off. */
const HEAVY = 30, HEAVY_WHEN_SLOW = 15, CALM = 12;
/** A desktop with browsers and a recorder holds less than this; a render model or a game more. */
const HEAVY_MIB = 2500;
/** Memory of others that jumps this much between two looks: a program that loads and unloads models. */
const SWING_MIB = 1500;
/** Signs within the last WINDOW looks (one every WATCH_MS) before we act. One, when the model has already become much slower than usual. */
const SURE = 3, WINDOW = 8;
const IGNORE_UNTIL_QUIET_MS = 60_000;
export const WATCH_MS = 3000;
/** A render pauses between two clips. Quiet for this long means finished; a program that came back sooner gets longer next time. */
const QUIET_MS = 15_000, QUIET_MAX_MS = 120_000, CAME_BACK_MS = 90_000;
/** A finished program that keeps its model on the card may hold on to it this much longer; then the model loads with what is free. */
const KEEPS_MEMORY_MS = 60_000;
const NOT_A_GUEST = /^(dwm|tandemind|csrss|insufficient)/i;

interface Known { /** jobs seen */ n: number; /** usual length in seconds */ sec: number; quietMs?: number; /** times the person said "use it anyway" */ overruled?: number }
const known = (): Record<string, Known> => { try { return JSON.parse(getSetting('hub_card_known') || '{}'); } catch { return {}; } };
function learn(name: string, change: (k: Known) => void): void {
  const all = known();
  const k = all[name] ?? { n: 0, sec: 0 };
  change(k);
  delete all[name]; // the newest last, so the oldest fall off
  all[name] = k;
  setSetting('hub_card_known', JSON.stringify(Object.fromEntries(Object.entries(all).slice(-40))));
}
/** How long this program usually needs, once it was seen twice. */
export const usualSeconds = (name: string): number | undefined => { const k = known()[name]; return k && k.n >= 2 ? Math.round(k.sec) : undefined; };

export const watchOn = (): boolean => getSetting('hub_card_watch') !== 'off';
/** Switching it on or off also forgets which programs were overruled. */
export function setWatch(on: boolean): void {
  setSetting('hub_card_watch', on ? 'on' : 'off');
  setSetting('hub_card_known', JSON.stringify(Object.fromEntries(Object.entries(known()).map(([k, v]) => [k, { ...v, overruled: 0 }]))));
}

/** Decides from one reading to the next. Holds no clock and starts nothing, so every rule can be tested. */
export class CardWatch {
  guest: Guest | null = null;
  /** The last looks, newest last. A render works in pulses: load a model, compute, unload, load the next. */
  private signs: { user: CardUser | null }[] = [];
  private memory: number | null = null;
  private quietSince: number | null = null;
  private blind = 0;
  private last: { name: string; at: number } | null = null;
  /** Told to leave the card alone until nobody has worked on it for a while. */
  private ignoring = false;
  /** Somebody looks heavy, but there are not enough signs yet. */
  get suspects(): boolean { return this.signs.some(s => s.user); }

  /** `slow`: the model writes much slower than it usually does. `ownMove`: our own model is coming or going, so swings of memory say nothing. */
  look(r: CardReading | null, now: number, slow = false, ownMove = false): Guest | null {
    if (!r) { // no answer from the driver: do not keep the model away for ever because of it
      if (this.guest && ++this.blind >= 10) this.leave(now);
      return this.guest;
    }
    this.blind = 0;
    const swing = !ownMove && this.memory !== null && Math.abs(r.othersMiB - this.memory) >= SWING_MIB && Math.max(r.othersMiB, this.memory) >= HEAVY_MIB;
    const holds = r.othersMiB >= HEAVY_MIB || r.freeMiB < 700;
    this.memory = ownMove ? null : r.othersMiB;
    const overruled = (u: CardUser) => (known()[u.name]?.overruled ?? 0) >= 2;
    const users = r.users.filter(u => !NOT_A_GUEST.test(u.name) && !overruled(u)).sort((a, b) => b.load - a.load);
    const top = users[0];
    const working = holds && top && top.load >= (slow ? HEAVY_WHEN_SLOW : HEAVY) ? top : null;
    // Memory that comes and goes belongs to a program that only computes, when there is one; its name is a guess until it works.
    const moving = swing && !r.users.some(overruled) ? users.find(u => u.compute) ?? { pid: 0, name: 'Another program', load: 0 } : null;
    const sign = working ?? moving;

    if (this.guest) {
      if (sign || (r.users.find(u => u.pid === this.guest!.pid)?.load ?? 0) >= CALM) this.quietSince = null;
      else {
        this.quietSince ??= now;
        const quiet = known()[this.guest.name]?.quietMs ?? QUIET_MS;
        const full = holds && r.users.some(u => u.pid === this.guest!.pid);
        if (now - this.quietSince >= quiet + (full ? KEEPS_MEMORY_MS : 0)) this.leave(this.quietSince, now);
      }
      return this.guest;
    }
    if (this.ignoring) {
      if (sign) this.quietSince = null;
      else if (now - (this.quietSince ??= now) >= IGNORE_UNTIL_QUIET_MS) { this.ignoring = false; this.quietSince = null; }
      return null;
    }
    this.signs = [...this.signs, { user: sign }].slice(-WINDOW);
    const seen = this.signs.flatMap(s => s.user ?? []);
    if (!sign || seen.length < (slow && working ? 1 : SURE)) return null;
    const who = seen.sort((a, b) => b.load - a.load)[0]!;
    this.signs = [];
    this.quietSince = null;
    if (this.last?.name === who.name && now - this.last.at < CAME_BACK_MS) learn(who.name, k => { k.quietMs = Math.min(QUIET_MAX_MS, (k.quietMs ?? QUIET_MS) * 2); });
    return this.guest = { pid: who.pid, name: who.name, since: now };
  }

  /** The person wants the model now. Twice for the same program, and it is left alone from then on. */
  overrule(): boolean {
    if (!this.guest) return false;
    learn(this.guest.name, k => { k.overruled = (k.overruled ?? 0) + 1; });
    this.ignoring = true;
    this.guest = null;
    this.quietSince = null;
    return true;
  }

  reset(): void { this.guest = null; this.signs = []; this.memory = null; this.quietSince = null; this.ignoring = false; }

  private leave(finished: number, now = finished): void {
    const g = this.guest!;
    const sec = Math.max(1, (finished - g.since) / 1000);
    learn(g.name, k => { k.n++; k.sec = k.n === 1 ? sec : k.sec * 0.7 + sec * 0.3; });
    this.last = { name: g.name, at: now };
    this.guest = null;
    this.quietSince = null;
  }
}

const run = (args: string[]) => new Promise<string | null>(resolve => {
  execFile(process.env.LOCALHUB_NVIDIA_SMI ?? 'nvidia-smi', args, { timeout: 5000, windowsHide: true }, (err, out) => resolve(err ? null : String(out)));
});

/** `nvidia-smi pmon -s u`: gpu, pid, type, then loads whose number differs between drivers, then the name. */
export function parsePmon(text: string): CardUser[] {
  const head = /^#\s*gpu\s.*$/m.exec(text)?.[0].replace(/^#\s*/, '').trim().split(/\s+/);
  const sm = head?.indexOf('sm') ?? -1, type = head?.indexOf('type') ?? -1;
  if (!head || sm < 0) return [];
  return text.split(/\r?\n/).filter(l => l && !l.startsWith('#')).flatMap(l => {
    const f = l.trim().split(/\s+/);
    const pid = Number(f[1]);
    return f[0] === '0' && pid > 0 ? [{ pid, name: f.slice(head.length - 1).join(' ').replace(/\.exe$/i, ''), load: Number(f[sm]) || 0, ...(f[type] === 'C' ? { compute: true } : {}) }] : [];
  });
}

/** "python" says nothing to a person: the folder it runs from does. */
export function friendlyName(name: string, file?: string): string {
  if (!file) return name.replace(/^pythonw?$/i, 'A Python program');
  const known = /comfyui|mythicframe|resolve|blender|ollama|lm ?studio|unsloth/i.exec(file)?.[0].toLowerCase();
  return ({ comfyui: 'ComfyUI', mythicframe: 'MythicFrame', resolve: 'DaVinci Resolve', blender: 'Blender', ollama: 'Ollama', unsloth: 'Unsloth' } as Record<string, string>)[known ?? '']
    ?? (known ? 'LM Studio' : path.win32.basename(file).replace(/\.exe$/i, '').replace(/^pythonw?$/i, 'A Python program'));
}

const names = new Map<number, string>();
/** Who uses the card besides us. Null when it cannot be read (no NVIDIA card or driver tools). */
export async function readCard(own: number[], ownMiB: number): Promise<CardReading | null> {
  const [pmon, mem] = await Promise.all([run(['pmon', '-c', '1', '-s', 'u']), run(['--query-gpu=memory.used,memory.free', '--format=csv,noheader,nounits'])]);
  const [used, free] = (mem ?? '').split('\n')[0]!.split(',').map(Number);
  if (pmon === null || !Number.isFinite(used) || !Number.isFinite(free)) return null;
  const users = parsePmon(pmon).filter(u => !own.includes(u.pid));
  // Paths only for the few that do real work, and once per program.
  if (users.some(u => (u.load >= HEAVY_WHEN_SLOW || u.compute) && !names.has(u.pid))) {
    for (const line of (await run(['--query-compute-apps=pid,process_name', '--format=csv,noheader']) ?? '').split(/\r?\n/)) {
      const at = line.indexOf(',');
      const pid = Number(line.slice(0, at)), file = line.slice(at + 1).trim();
      const user = users.find(u => u.pid === pid);
      if (user) names.set(pid, friendlyName(user.name, /[\\/]/.test(file) ? file : undefined));
    }
    for (const pid of names.keys()) if (!users.some(u => u.pid === pid)) names.delete(pid);
  }
  return { users: users.map(u => ({ ...u, name: names.get(u.pid) ?? u.name })), othersMiB: Math.max(0, used! - ownMiB), freeMiB: free! };
}

// ── how fast the model usually writes ───────────────────────────────────────

const speeds = (): Record<string, number> => { try { return JSON.parse(getSetting('hub_model_speed') || '{}'); } catch { return {}; } };
export const usualSpeed = (key: string): number | undefined => speeds()[key];
/** Speed of the last answer in the engine's log. Short answers say little, so they do not count. */
export function lastSpeed(log: string): number | undefined {
  const all = [...log.matchAll(/^.*\|\s+eval time =\s*[\d.]+ ms \/\s*(\d+) tokens.*?([\d.]+) tokens per second/gm)].filter(m => Number(m[1]) >= 30);
  return all.length ? Number(all.at(-1)![2]) : undefined;
}
/** Remember a speed that was measured while nobody else used the card. */
export function noteSpeed(key: string, tps: number): void {
  const all = speeds();
  const old = all[key];
  delete all[key];
  all[key] = Math.round((old ? old * 0.8 + tps * 0.2 : tps) * 10) / 10;
  setSetting('hub_model_speed', JSON.stringify(Object.fromEntries(Object.entries(all).slice(-40))));
}
