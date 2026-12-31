import { execFile, execFileSync, spawn, type ChildProcess } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import type { Db } from '../db/types.js';
import { getSetting, setSetting } from '../db/index.js';
import { connectLocalBackend, LocalLaneError } from './local-lane.js';
import { hubDataDir, installedEngine } from './engine-install.js';
import { noteSwitch } from './hub-route.js';
import { routePref, type RoutePref } from './route-pref.js';
import { looksPrivate } from './private-text.js';
import { clearCooldownsForKey } from './ratelimit.js';
import { CardWatch, WATCH_MS, lastSpeed, noteSpeed, readCard, usualSeconds, usualSpeed, watchOn, type CardReading } from './card-watch.js';

// Tandemind built-in engine: run a GGUF model with llama.cpp's llama-server as a
// child process, register it as the local lane, stop it again. One model at a
// time (one GPU). The GPU check refuses instead of crashing the driver.

const PORT = Number(process.env.LOCALHUB_ENGINE_PORT ?? 31418);
const MARGIN_MIB = 600;

export interface GgufModel {
  path: string;
  id: string;
  name: string;
  arch: string;
  sizeMiB: number;
  layers: number;
  maxContext: number;
  /** KV cache bytes per token (f16), from the GGUF header; absent when the header does not say. */
  kvBytesPerToken?: number;
  sampling?: GgufSampling;
  /** Mixture-of-experts model: its expert weights can stay in RAM. */
  moe?: boolean;
  /** Vision projector next to the model (sizeMiB includes it). */
  mmproj?: string;
  mmprojMiB?: number;
}

export interface EngineState {
  status: 'idle' | 'loading' | 'ready' | 'error';
  /** ms since epoch of the last request served; drives the idle unload. */
  lastUsed?: number;
  /** The model the person took off the card. Automatic leaves it off until it is loaded again. */
  dropped?: { name: string; path: string };
  /** Minutes of no use before the model is unloaded; 0 = never. */
  idleMinutes?: number;
  model?: { id: string; name: string; path: string; hasVision?: boolean };
  gpuLayers?: number;
  totalLayers?: number;
  context?: number;
  /** Graphics memory the loaded model takes. */
  vramMiB?: number;
  error?: string;
  /** Another program has the graphics card, and the model waits for it. `asked`: it borrowed the card itself. */
  card?: { by: string; since: number; usualSec?: number; asked?: boolean; /** questions and jobs that wait for it */ waiting: number };
  watch?: boolean;
  /** Words (tokens) a second: the last answer, and what these settings usually do on this PC. */
  speed?: { last?: number; usual?: number };
  /** While loading: when it started, and how long this model took last time, for a progress bar. */
  startedAt?: number;
  expectedMs?: number;
  /** Something the user should know, e.g. the context was lowered to fit. */
  note?: string;
  /** Requests being answered by this model right now. */
  busy?: number;
}

// ── engine binary ───────────────────────────────────────────────────────────

const EXE = process.platform === 'win32' ? 'llama-server.exe' : 'llama-server';

export function findEngine(env: NodeJS.ProcessEnv = process.env): string | null {
  const home = os.homedir();
  const candidates = [
    env.LOCALHUB_ENGINE,
    installedEngine(),
    env.APPDATA && path.join(env.APPDATA, 'LocalHub', 'engine', EXE),
    path.join(home, '.unsloth', 'llama.cpp', 'build', 'bin', 'Release', EXE),
    path.join(home, '.localhub', 'engine', EXE),
  ];
  return candidates.find((c): c is string => !!c && fs.existsSync(c)) ?? null;
}

const helpSeen = new Map<string, string>();
/** Whether this engine knows an option: asked once per version, from its own --help. */
export function engineKnows(option: string, engine = findEngine()): boolean {
  if (!engine || engine.endsWith('.mjs')) return false; // none, or the test double
  try {
    const key = `${engine}|${fs.statSync(engine).mtimeMs}`; // an updated engine is asked again
    let help = helpSeen.get(key);
    if (help === undefined) {
      help = execFileSync(engine, ['--help'], { env: engineEnv(engine), timeout: 5000, windowsHide: true, encoding: 'utf8', maxBuffer: 4 << 20, stdio: ['ignore', 'pipe', 'ignore'] });
      helpSeen.set(key, help);
    }
    return help.includes(option);
  } catch { return false; }
}
/** Whether this engine can keep a mixture-of-experts model in RAM with a GPU cache for the busy experts (--moe-cache-mib). */
export const engineHasMoeCache = (engine = findEngine()): boolean => engineKnows('--moe-cache-mib', engine);

/** Unsloth's llama.cpp build borrows the CUDA runtime DLLs shipped with its torch. */
function engineEnv(engine: string): NodeJS.ProcessEnv {
  const torchLib = path.join(os.homedir(), '.unsloth', 'studio', 'unsloth_studio', 'Lib', 'site-packages', 'torch', 'lib');
  if (!engine.includes(`${path.sep}.unsloth${path.sep}`) || !fs.existsSync(torchLib)) return process.env;
  return { ...process.env, PATH: `${torchLib}${path.delimiter}${process.env.PATH ?? ''}` };
}

// ── models on disk ──────────────────────────────────────────────────────────

/** Read the few GGUF header facts needed. */
/** Sampling values the model's maker recommends, when the converter put them in the file (general.sampling.*). */
export interface GgufSampling { temp?: number; top_p?: number; top_k?: number; min_p?: number }
export interface GgufMeta { arch: string; layers: number; context: number; kvBytesPerToken?: number; expertCount?: number; sampling?: GgufSampling }
export function readGgufMeta(file: string): GgufMeta | null {
  let fd: number;
  try { fd = fs.openSync(file, 'r'); } catch { return null; }
  try {
    // Some converters write the layer count after the tokenizer tables (~11 MB in
    // real Qwen files), so look further only when the first megabyte is not enough.
    const first = parseGguf(fd, 1 << 20);
    return first?.kvBytesPerToken !== undefined ? first : parseGguf(fd, 32 << 20) ?? first;
  } finally {
    fs.closeSync(fd);
  }
}

function parseGguf(fd: number, size: number): GgufMeta | null {
  const buf = Buffer.alloc(size);
  const len = fs.readSync(fd, buf, 0, size, 0);
  if (len < 24 || buf.toString('latin1', 0, 4) !== 'GGUF') return null;
  const kv: Record<string, unknown> = {};
  const found = () => {
    const arch = String(kv['general.architecture'] ?? '');
    const context = Number(kv[`${arch}.context_length`] ?? 0);
    const layers = Number(kv[`${arch}.block_count`] ?? 0);
    if (!arch || !context || !layers) return null;
    // Attention cache per token: only when the header gives plain numbers (some models list one per layer).
    const list = (key: string) => kv[`${arch}.attention.${key}`];
    const sum = (v: unknown) => (Array.isArray(v) ? (v as number[]).reduce((t, n) => t + n, 0) : Number(v ?? 0));
    const kvHeads = sum(list('head_count_kv')); // total over layers when given per layer, else per layer
    const perLayer = Array.isArray(list('head_count_kv'));
    const heads = Array.isArray(list('head_count')) ? Math.max(0, ...(list('head_count') as number[])) : Number(list('head_count') ?? 0);
    const embd = Number(kv[`${arch}.embedding_length`] ?? 0);
    const keyLen = Number(kv[`${arch}.attention.key_length`] ?? (heads && embd ? embd / heads : 0));
    const valLen = Number(kv[`${arch}.attention.value_length`] ?? keyLen);
    const every = Number(kv[`${arch}.full_attention_interval`] ?? 1) || 1; // hybrid models cache only some layers
    const kvBytesPerToken = kvHeads && keyLen ? Math.round((perLayer ? 1 : layers / every) * kvHeads * (keyLen + valLen) * 2) : undefined;
    const expertCount = Number(kv[`${arch}.expert_count`] ?? 0);
    const sampling: GgufSampling = {};
    for (const k of ['temp', 'top_p', 'top_k', 'min_p'] as const) {
      const v = kv[`general.sampling.${k}`];
      if (typeof v === 'number' && Number.isFinite(v)) sampling[k] = Math.round(v * 1000) / 1000;
    }
    return { arch, layers, context, ...(kvBytesPerToken ? { kvBytesPerToken } : {}), ...(expertCount > 1 ? { expertCount } : {}), ...(Object.keys(sampling).length ? { sampling } : {}) };
  };
  try {
    const count = Number(buf.readBigUInt64LE(16));
    let off = 24;
    const u64 = () => { const v = Number(buf.readBigUInt64LE(off)); off += 8; return v; };
    const str = () => { const n = u64(); const s = buf.toString('utf8', off, off + n); off += n; return s; };
    const sizes: Record<number, number> = { 0: 1, 1: 1, 2: 2, 3: 2, 4: 4, 5: 4, 6: 4, 7: 1, 10: 8, 11: 8, 12: 8 };
    const value = (type: number): unknown => {
      if (type === 8) return str();
      if (type === 9) {
        const inner = buf.readUInt32LE(off); off += 4;
        const n = u64();
        if ((inner === 4 || inner === 5) && n <= 1024) { // a per-layer list of numbers: keep it
          const list = Array.from({ length: n }, (_, i) => (inner === 4 ? buf.readUInt32LE(off + i * 4) : buf.readInt32LE(off + i * 4)));
          off += n * 4;
          return list;
        }
        if (inner !== 8) off += n * (sizes[inner] ?? 0); // fixed width: skip in one step
        else for (let i = 0; i < n; i++) { const length = u64(); off += length; }
        return undefined;
      }
      const at = off; off += sizes[type] ?? 0;
      if (type === 4) return buf.readUInt32LE(at);
      if (type === 5) return buf.readInt32LE(at);
      if (type === 6) return buf.readFloatLE(at);
      if (type === 10) return Number(buf.readBigUInt64LE(at));
      return undefined;
    };
    for (let i = 0; i < count && off + 12 < len; i++) {
      const key = str();
      const type = buf.readUInt32LE(off); off += 4;
      const v = value(type);
      if (!key.startsWith('tokenizer.')) kv[key] = v;
      if (found()?.kvBytesPerToken !== undefined && (kv[`${found()!.arch}.expert_count`] !== undefined || key.startsWith('tokenizer.'))) break;
    }
  } catch { /* ran past the buffer: use what was read */ }
  return found();
}

export function modelFolders(env: NodeJS.ProcessEnv = process.env): string[] {
  let extra: string[] = [];
  try { extra = JSON.parse(getSetting('hub_model_dirs') || '[]'); } catch { /* bad setting: ignore */ }
  const defaults = [
    env.HF_HUB_CACHE,
    env.HF_HOME && path.join(env.HF_HOME, 'hub'),
    path.join(os.homedir(), '.cache', 'huggingface', 'hub'),
    path.join(hubDataDir(), 'models'),
  ];
  return [...new Set([...defaults, ...extra].filter((d): d is string => !!d && fs.existsSync(d)).map(d => path.resolve(d)))];
}

export function setExtraFolders(folders: string[]): void {
  const missing = folders.find(f => !path.isAbsolute(f) || !fs.existsSync(f));
  if (missing) throw new LocalLaneError(`folder not found: ${missing}`);
  const root = folders.find(f => path.parse(path.resolve(f)).root === path.resolve(f));
  if (root) throw new LocalLaneError(`${root} is a whole drive; pick the folder that holds your models (it is searched six levels deep)`);
  setSetting('hub_model_dirs', JSON.stringify(folders));
  setSetting('hub_model_places', '{}');
  scanAt = 0;
}

/** The folder to look in for this file: its Hugging Face cache as a whole, or just its own folder. */
function holderOf(file: string): { dir: string; depth: number } {
  const parts = file.split(path.sep);
  const cache = parts.findIndex(p => p.startsWith('models--'));
  return cache > 0 ? { dir: parts.slice(0, cache).join(path.sep), depth: 6 } : { dir: path.dirname(file), depth: 0 };
}

// A folder the person added can be a whole workspace: walking D:\AI froze the app for 1.6 s, every few seconds.
// So the places where models were found are remembered, and only those are read again. The rest is searched
// without holding anything up, every 10 minutes.
type Places = Record<string, { dir: string; depth: number }[]>;
const places = (): Places => { try { return JSON.parse(getSetting('hub_model_places') || '{}'); } catch { return {}; } };
const LOOK_FOR_NEW_MS = 10 * 60_000;
const lookedForNew = new Map<string, number>();
const keepPlaces = (root: string, files: string[]) => {
  const all = new Map(files.map(holderOf).map(h => [h.dir, h]));
  setSetting('hub_model_places', JSON.stringify({ ...places(), [root]: [...all.values()] }));
};
async function searchForNew(root: string, maxDepth = 6): Promise<void> {
  const files: string[] = [];
  const walk = async (dir: string, depth: number): Promise<void> => {
    const entries = await fs.promises.readdir(dir, { withFileTypes: true }).catch(() => [] as fs.Dirent[]);
    for (const e of entries) {
      if (e.isDirectory()) { if (depth < maxDepth && !NOT_FOR_MODELS.includes(e.name)) await walk(path.join(dir, e.name), depth + 1); }
      else if (/\.gguf$/i.test(e.name)) files.push(path.join(dir, e.name));
    }
  };
  await walk(root, 0);
  keepPlaces(root, files);
}

/** Every model in the folders Tandemind knows, without walking the big ones again. */
export function listModels(): GgufModel[] {
  let extra: string[] = [];
  try { extra = (JSON.parse(getSetting('hub_model_dirs') || '[]') as string[]).map(d => path.resolve(d)); } catch { /* bad setting: ignore */ }
  const known = places();
  const where = modelFolders().flatMap(root => {
    if (!extra.includes(root)) return [{ dir: root, depth: 6 }];
    if (!known[root]) { // the first time only
      keepPlaces(root, scanModels([root]).map(m => m.path));
      lookedForNew.set(root, Date.now());
      return places()[root]!;
    }
    if (Date.now() - (lookedForNew.get(root) ?? 0) > LOOK_FOR_NEW_MS) {
      lookedForNew.set(root, Date.now());
      void searchForNew(root).catch(() => {});
    }
    return known[root]!;
  });
  return scanModels(where);
}
/** A model by its file. One that was put there a moment ago is searched for. */
export const modelAt = (file: string): GgufModel | undefined => listModels().find(m => m.path === file) ?? scanModels(modelFolders()).find(m => m.path === file);

/**
 * "Scan for models": find the chat models under a folder the person picked, and remember
 * where they are. What is saved is the narrowest folder that holds them (a Hugging Face
 * cache, or the model's own folder), so picking a big parent does not mean re-walking it.
 */
export function scanFolder(folder: string): { found: GgufModel[] } {
  const full = path.resolve(folder);
  let isDir = false;
  try { isDir = path.isAbsolute(folder) && fs.statSync(full).isDirectory(); } catch { /* below */ }
  if (!isDir) throw new LocalLaneError(`folder not found: ${folder}`);
  if (path.parse(full).root === full) throw new LocalLaneError(`${full} is a whole drive; pick the folder that holds your models`);
  const found = scanModels([full]);
  if (found.length === 0) return { found };
  const holders = [...new Set(found.map(m => holderOf(m.path).dir))];
  const within = (child: string, parent: string) => { const rel = path.relative(parent, child); return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel)); };
  let saved: string[] = [];
  try { saved = (JSON.parse(getSetting('hub_model_dirs') || '[]') as string[]).filter(d => fs.existsSync(d)); } catch { /* bad setting: start over */ }
  const all = [...new Set([...saved, ...holders])];
  setExtraFolders(all.filter(d => !all.some(o => o !== d && within(d, o))));
  return { found };
}

// The page polls the list; a header is 1 MB to read, so remember it until the file changes.
const metaCache = new Map<string, { mtime: number; meta: ReturnType<typeof readGgufMeta> }>();
function cachedMeta(file: string) {
  let mtime = 0;
  try { mtime = fs.statSync(file).mtimeMs; } catch { return null; }
  const hit = metaCache.get(file);
  if (hit?.mtime === mtime) return hit.meta;
  const meta = readGgufMeta(file);
  metaCache.set(file, { mtime, meta });
  return meta;
}

/** A separate per-layer-embedding table next to the model (Qwen4 ships one instead of its last shard). */
function ngramTable(modelDir: string): string | undefined {
  const dir = path.join(modelDir, 'ngram');
  try {
    const file = fs.readdirSync(dir).find(f => f.endsWith('.gguf'));
    return file && path.join(dir, file);
  } catch {
    return undefined;
  }
}

const NOT_FOR_MODELS = ['blobs', 'node_modules', '.git'];
/** Chat-capable GGUF models under the folders; split files count once. */
export function scanModels(folders: (string | { dir: string; depth: number })[], maxDepth = 6): GgufModel[] {
  const found = new Map<string, GgufModel>();
  const projectors = new Map<string, string[]>();
  const walk = (dir: string, depth: number, max: number) => {
    let entries: fs.Dirent[];
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const e of entries) {
      const full = path.join(dir, e.name);
      if (e.isDirectory()) {
        if (depth < max && !NOT_FOR_MODELS.includes(e.name)) walk(full, depth + 1, max);
        continue;
      }
      if (/\.gguf$/i.test(e.name) && /mmproj/i.test(e.name)) {
        projectors.set(dir, [...(projectors.get(dir) ?? []), full]);
      }
      // Companions of a model, not models: vision projectors, drafters, n-gram tables, later shards.
      if (!/\.gguf$/i.test(e.name) || /mmproj|dflash|ngram|drafter|-0000[2-9]-of-|-000[1-9]\d-of-/i.test(e.name)) continue;
      const meta = cachedMeta(full);
      if (!meta) continue;
      const shard = e.name.match(/^(.*)-00001-of-(\d{5})\.gguf$/i);
      const files = shard
        ? Array.from({ length: Number(shard[2]) }, (_, i) => path.join(dir, `${shard[1]}-${String(i + 1).padStart(5, '0')}-of-${shard[2]}.gguf`))
        : [full];
      const present = files.filter(f => fs.existsSync(f));
      if (present.length < files.length && !ngramTable(dir)) continue; // half a download
      const name = (shard?.[1] ?? e.name.replace(/\.gguf$/i, ''));
      found.set(name, {
        path: full,
        id: name.toLowerCase().replace(/[^a-z0-9._-]+/g, '-'),
        name,
        arch: meta.arch,
        sizeMiB: Math.round(present.reduce((t, f) => t + fs.statSync(f).size, 0) / 1048576),
        layers: meta.layers,
        maxContext: meta.context,
        ...(meta.kvBytesPerToken ? { kvBytesPerToken: meta.kvBytesPerToken } : {}),
        ...(meta.expertCount ? { moe: true } : {}),
        ...(meta.sampling ? { sampling: meta.sampling } : {}),
      });
    }
  };
  folders.forEach(f => (typeof f === 'string' ? walk(f, 0, maxDepth) : walk(f.dir, 0, f.depth)));
  // A projector belongs to the model only when it is the one model in its folder.
  const perDir = new Map<string, GgufModel[]>();
  for (const m of found.values()) perDir.set(path.dirname(m.path), [...(perDir.get(path.dirname(m.path)) ?? []), m]);
  for (const [dir, list] of perDir) {
    const files = (projectors.get(dir) ?? []).sort();
    const pick = files.find(f => /bf16|f16/i.test(f)) ?? files[0];
    if (list.length === 1 && pick) {
      list[0]!.mmproj = pick;
      list[0]!.mmprojMiB = Math.round(fs.statSync(pick).size / 1048576);
      list[0]!.sizeMiB += list[0]!.mmprojMiB;
    }
  }
  return [...found.values()].sort((a, b) => a.name.localeCompare(b.name));
}

// ── GPU ─────────────────────────────────────────────────────────────────────

export interface Gpu { name: string; totalMiB: number; freeMiB: number }

export function readGpu(): Promise<Gpu | null> {
  return new Promise(resolve => {
    execFile(process.env.LOCALHUB_NVIDIA_SMI ?? 'nvidia-smi', ['--query-gpu=name,memory.total,memory.free', '--format=csv,noheader,nounits'], { timeout: 5000 }, (err, out) => {
      const [name, total, free] = (out ?? '').split('\n')[0]?.split(',').map(s => s.trim()) ?? [];
      const override = Number(process.env.LOCALHUB_VRAM_FREE_MIB);
      if (err || !name) return void readGpuFromEngine().then(resolve);
      resolve({ name, totalMiB: Number(total), freeMiB: override > 0 ? override : Number(free) });
    });
  });
}

/** No NVIDIA tools (AMD, Intel): ask the engine itself, which lists each device with its memory. */
function readGpuFromEngine(): Promise<Gpu | null> {
  const engine = findEngine();
  if (!engine || engine.endsWith('.mjs')) return Promise.resolve(null);
  return new Promise(resolve => {
    execFile(engine, ['--list-devices'], { timeout: 20_000, env: engineEnv(engine), windowsHide: true }, (_err, stdout, stderr) => {
      for (const line of `${stdout}\n${stderr}`.split('\n')) {
        const m = /^\s*([\w.]+):\s*(.+?)\s*\((\d+) MiB, (\d+) MiB free\)/.exec(line);
        if (m && !/^cpu/i.test(m[1]!)) return resolve({ name: m[2]!, totalMiB: Number(m[3]), freeMiB: Number(m[4]) });
      }
      resolve(null);
    });
  });
}

// Pages poll the GPU a few times a second during a download: share one reading for 3 s.
let gpuReading: { at: number; key: string; value: Promise<Gpu | null> } | null = null;
export function readGpuCached(): Promise<Gpu | null> {
  const key = `${process.env.LOCALHUB_VRAM_FREE_MIB}|${process.env.LOCALHUB_NVIDIA_SMI}`;
  if (!gpuReading || gpuReading.key !== key || Date.now() - gpuReading.at > 3000) gpuReading = { at: Date.now(), key, value: readGpu() };
  return gpuReading.value;
}

// ── run settings ────────────────────────────────────────────────────────────
// What a person can change to run a bigger model on a smaller card: a smaller or
// 8-bit cache, experts of a mixture-of-experts model kept in RAM, fewer layers on the GPU.

export interface RunSettings {
  /** Cache type for keys and values; 8-bit halves it, 4-bit quarters it (needs flash attention, switched on with it). */
  kv?: 'f16' | 'q8_0' | 'q4_0';
  /** MoE only: expert weights of the first N layers stay in RAM (llama.cpp --n-cpu-moe). */
  moeCpuLayers?: number;
  /** MoE only: GPU memory (MiB) that caches the busiest of the experts kept in RAM (llama.cpp --moe-cache-mib). */
  moeCacheMiB?: number;
  /** Layers on the GPU; absent = as many as fit. */
  gpuLayers?: number;
  threads?: number;
  batch?: number;
  /** Whether the model thinks before it answers; absent = the model's own default. */
  thinking?: 'on' | 'off';
}
const KV_SCALE = { f16: 1, q8_0: 0.53, q4_0: 0.28 } as const;
/** Share of a MoE model's file that is expert weights; 0.8 matches the Qwen4 35B-A3B measurements (290 MiB per layer). */
const EXPERT_SHARE = 0.8;

export function normalizeSettings(s: RunSettings | undefined): RunSettings {
  const out: RunSettings = {};
  if (s?.kv && s.kv !== 'f16' && s.kv in KV_SCALE) out.kv = s.kv;
  if (s?.thinking === 'on' || s?.thinking === 'off') out.thinking = s.thinking;
  for (const k of ['moeCpuLayers', 'moeCacheMiB', 'gpuLayers', 'threads', 'batch'] as const) {
    const v = Number(s?.[k]);
    if (Number.isFinite(v) && (v > 0 || k === 'gpuLayers') && s?.[k] !== undefined) out[k] = Math.round(v);
  }
  if (!out.moeCpuLayers) delete out.moeCacheMiB; // nothing in RAM to cache
  return out;
}
/** Settings that change how much memory is used; threads and batch do not. */
const memoryKey = (s: RunSettings) => JSON.stringify([s.kv ?? '', s.moeCpuLayers ?? 0, s.gpuLayers ?? -1, ...(s.moeCacheMiB ? [s.moeCacheMiB] : [])]);
const isDefault = (s: RunSettings) => memoryKey(s) === JSON.stringify(['', 0, -1]);

type PlanModel = Pick<GgufModel, 'sizeMiB' | 'layers' | 'kvBytesPerToken' | 'moe' | 'mmprojMiB'>;
/** Expert weights per layer; the vision projector is not part of them. */
const expertMiBPerLayer = (m: PlanModel) => (m.moe ? ((m.sizeMiB - (m.mmprojMiB ?? 0)) * EXPERT_SHARE) / m.layers : 0);

/**
 * How many layers fit. Weights split evenly over layers; the cache comes from the model's
 * own header when it gives one. A memory use measured on this PC for the same file,
 * context and settings replaces the estimate. `ramMiB` is what the parts kept on the CPU need.
 */
export function planLoad(model: PlanModel, context: number, freeMiB: number, measuredMiB?: number, settings?: RunSettings) {
  const s = normalizeSettings(settings);
  const scale = KV_SCALE[s.kv ?? 'f16'];
  const all = model.layers + 1; // +1: the output layer
  const cpuLayers = Math.min(s.moeCpuLayers ?? 0, model.layers);
  const expertsOnCpu = cpuLayers * expertMiBPerLayer(model);
  const share = s.gpuLayers !== undefined ? Math.min(s.gpuLayers, all) / all : 1;
  const cacheMiB = model.kvBytesPerToken ? (model.kvBytesPerToken * context * scale) / 1048576 : null;
  const overhead = (s.moeCacheMiB ?? 0) + (cacheMiB !== null ? OVERHEAD_MIB + Math.ceil(cacheMiB) : 700 + Math.ceil((context / 32768) * 900 * scale));
  const weights = (model.sizeMiB - expertsOnCpu) * share;
  const neededMiB = Math.round(measuredMiB !== undefined ? measuredMiB + MARGIN_MIB : weights + overhead + MARGIN_MIB);
  const room = freeMiB - overhead - MARGIN_MIB;
  const fits = neededMiB <= freeMiB;
  // Automatic layer count only when the person did not choose one.
  const gpuLayers = s.gpuLayers !== undefined ? Math.min(s.gpuLayers, all)
    : fits ? all : Math.max(0, Math.floor((room / Math.max(1, model.sizeMiB - expertsOnCpu)) * all));
  // What stays on the CPU needs RAM: the experts kept there, and the layers that did not fit on the GPU.
  const ramMiB = Math.round(expertsOnCpu + (model.sizeMiB - expertsOnCpu) * (1 - Math.min(1, gpuLayers / all)));
  return { neededMiB, gpuLayers, totalLayers: all, fits, ramMiB, moeCpuLayers: cpuLayers };
}

/** Expert cache sizes to try. Qwen4 35B-A3B on an RTX 4080 SUPER: 4000 gave 111-134 tokens/s in 7 GB, 2000 gave 94-101 in 5 GB. */
const MOE_CACHES = [4000, 2000];
/** RAM left for everything else when all experts move to RAM. */
const RAM_SPARE_MIB = 3000;
const OVERHEAD_MIB = 300; // compute buffers and the CUDA context, beyond weights and cache

// Memory use seen on this PC, per file, context and memory settings, from full-GPU loads.
const measureKey = (file: string, context: number, s: RunSettings = {}) => (isDefault(s) ? `${file}|${context}` : `${file}|${context}|${memoryKey(s)}`);
function readMeasured(): Record<string, number> {
  try { return JSON.parse(getSetting('hub_vram_measured') || '{}'); } catch { return {}; }
}
export function measuredFor(model: Pick<GgufModel, 'path' | 'sizeMiB'>, context: number, settings?: RunSettings): number | undefined {
  const s = normalizeSettings(settings);
  const mib = readMeasured()[measureKey(model.path, context, s)];
  return mib && mib >= (isDefault(s) ? model.sizeMiB : 256) ? mib : undefined;
}
function saveMeasured(file: string, context: number, mib: number, settings?: RunSettings): void {
  const all = readMeasured();
  const key = measureKey(file, context, normalizeSettings(settings));
  delete all[key];
  all[key] = Math.round(mib);
  setSetting('hub_vram_measured', JSON.stringify(Object.fromEntries(Object.entries(all).slice(-100))));
}
/** planLoad with whatever is known about this file, context and settings. */
export const planModel = (model: GgufModel, context: number, freeMiB: number, settings?: RunSettings) => planLoad(model, context, freeMiB, measuredFor(model, context, settings), settings);

export interface Suggestion { context: number; settings: RunSettings; plan: ReturnType<typeof planLoad>; ramOk: boolean; notes: string[] }

/**
 * The gentlest settings that fit: as it is, then an 8-bit cache, then (mixture-of-experts) all experts
 * in RAM with a GPU cache when the engine can and there is RAM to spare, else just enough experts
 * kept in RAM, then a smaller context, then part of the model on the CPU. Says what it did.
 */
export function suggestSettings(model: GgufModel, context: number, freeMiB: number, freeRamMiB: number, moeCache = engineHasMoeCache()): Suggestion {
  const mk = (c: number, s: RunSettings, notes: string[]): Suggestion => {
    const plan = planModel(model, c, freeMiB, s);
    return { context: c, settings: s, plan, ramOk: plan.ramMiB <= freeRamMiB * 0.9, notes };
  };
  const plain = mk(context, {}, ['It fits as it is.']);
  if (plain.plan.fits) return plain;
  const q8 = mk(context, { kv: 'q8_0' }, ['An 8-bit cache makes it fit.']);
  if (q8.plan.fits) return q8;
  if (model.moe && moeCache) {
    for (const moeCacheMiB of MOE_CACHES) {
      const c = mk(context, { kv: 'q8_0', moeCpuLayers: model.layers, moeCacheMiB }, []);
      if (!c.plan.fits || c.plan.ramMiB + RAM_SPARE_MIB > freeRamMiB) continue;
      c.notes.push(`All experts stay in RAM (about ${(c.plan.ramMiB / 1024).toFixed(1)} GB) and the busy ones are cached on the graphics card, so it needs about ${(c.plan.neededMiB / 1024).toFixed(1)} GB there.`);
      return c;
    }
  }
  if (model.moe) {
    const per = expertMiBPerLayer(model);
    const n = Math.ceil((q8.plan.neededMiB - freeMiB) / per);
    if (n <= model.layers) {
      const moe = mk(context, { kv: 'q8_0', moeCpuLayers: Math.max(1, n) }, [`8-bit cache, and the experts of ${Math.max(1, n)} of ${model.layers} layers stay in RAM (about ${(Math.max(1, n) * per / 1024).toFixed(1)} GB).`]);
      if (!moe.ramOk) moe.notes.push('There is not enough free RAM for that right now: close other programs first.');
      return moe;
    }
  }
  for (const c of [32768, 16384, 8192, 4096].filter(c => c < context)) {
    const s = mk(c, { kv: 'q8_0' }, [`8-bit cache and a ${c / 1024}k context make it fit.`]);
    if (s.plan.fits) return s;
  }
  const floor = Math.min(context, 4096);
  const base = planModel(model, floor, freeMiB, { kv: 'q8_0' });
  const part = mk(floor, { kv: 'q8_0', gpuLayers: base.gpuLayers }, [`Only ${base.gpuLayers} of ${base.totalLayers} layers fit on the GPU, so part of it runs on the CPU: slower.`]);
  return part;
}

// ── lifecycle ───────────────────────────────────────────────────────────────

let child: ChildProcess | null = null;
let state: EngineState = { status: 'idle' };
let generation = 0;
/** GPU memory the running model holds, so a swap can count it as reclaimable. */
let usedMiB = 0;
/** RAM it holds for the parts kept there (planned, not measured): a swap frees that too. */
let usedRamMiB = 0;
/** When the last load failed: a request that names that model gets the same error for a minute instead of another start. */
let errorAt = 0;

export const engineState = (): EngineState => ({ ...state, lastUsed, idleMinutes: idleMinutes(), busy: inflight, watch: watchOn(), ...(pausedByUser && state.status === 'idle' && droppedModel ? { dropped: droppedModel } : {}), ...(cardHolder() ? { card: cardHolder() } : {}), ...(state.status === 'ready' && (lastTps || usualSpeed(speedKey)) ? { speed: { last: lastTps, usual: usualSpeed(speedKey) } } : {}) });

// Every start and stop goes through one queue, so two requests can never spawn two servers.
let tail: Promise<unknown> = Promise.resolve();
function serial<T>(fn: () => Promise<T>): Promise<T> {
  const run = tail.then(fn);
  tail = run.catch(() => {});
  return run;
}

// Requests being answered. A swap or idle unload waits for them; the Unload button does not.
let inflight = 0;
/** The user pressed Unload: do not bring the model back for the next request. */
let pausedByUser = false;
let droppedModel: { name: string; path: string } | null = null;
let warmFailedAt = 0;
/** Another program (a video render) has the graphics card until then. Private requests wait for it, Automatic uses the cloud. */
let lentUntil = 0;
/** How often it was lent: a load that was stopped for a render starts again afterwards. */
let loans = 0;
let lentSince = 0;
const watch = new CardWatch();
let waiters = 0;
export const cardLent = () => Date.now() < lentUntil || watch.guest !== null;
function cardHolder(): EngineState['card'] {
  if (watch.guest) { const { name: by, since } = watch.guest; const usualSec = usualSeconds(by); return { by, since, waiting: waiters, ...(usualSec ? { usualSec } : {}) }; }
  return Date.now() < lentUntil ? { by: 'A render', since: lentSince, asked: true, waiting: waiters } : undefined;
}
/** Browsers and fetch give up on a silent request after 5 minutes: answer with a reason before that, and leave time to load the model and write the answer. */
export const LENT_WAIT_MS = 200_000;
export const CARD_BUSY = 'Another program is still working on your graphics card. Your model comes back when it is done: send this again then.';
/** Lend the card for `seconds` (call again to extend, 0 gives it back). A running answer is finished first. Nothing is loaded afterwards until someone asks. */
export async function lendCard(db: Db, seconds: number): Promise<void> {
  if (seconds > 0 && Date.now() >= lentUntil) lentSince = Date.now();
  lentUntil = seconds > 0 ? Date.now() + seconds * 1000 : 0;
  if (seconds > 0) loans++;
  if (seconds > 0) await makeRoom(db);
}
/** Free the card once the running answer is finished. */
async function makeRoom(db: Db): Promise<void> {
  if (state.status === 'idle') return;
  await serial(async () => {
    await drain(DRAIN_MS);
    if (cardLent()) await stopEngine(db);
  });
}

// ── programs that do not ask ────────────────────────────────────────────────

let reader: ((own: number[], ownMiB: number) => Promise<CardReading | null>) | null = process.env.VITEST ? null : readCard;
export function setCardReaderForTests(r: typeof reader): void { reader = r; watch.reset(); lookedAt = 0; }
let looking: Promise<void> | null = null;
let lookedAt = 0;
/** One look at the card. A heavy program gets it after the running answer; when it is quiet again the next request loads the model. */
export function lookAtCard(db: Db): Promise<void> {
  return looking ??= (async () => {
    if (!reader || Date.now() < lentUntil) return;
    if (!watchOn()) { watch.reset(); return; }
    const had = watch.guest;
    const usual = usualSpeed(speedKey);
    const now = watch.look(await reader([process.pid, process.ppid, ...(child?.pid ? [child.pid] : [])], usedMiB), Date.now(), !!usual && !!lastTps && lastTps < usual * 0.5, state.status !== 'ready' && !had);
    lookedAt = Date.now();
    if (now && !had) { loans++; lastTps = undefined; console.log(`[engine] ${now.name} works on the graphics card: the local model makes room`); }
    if (had && !now) console.log(`[engine] ${had.name} is done with the graphics card`);
  })().finally(() => { looking = null; }).then(() => {
    // An answer that takes longer than the wait is not cut off: the next look tries again.
    if (watch.guest) void makeRoom(db).catch(() => {});
  });
}
/** Before a load that nobody pressed a button for: is somebody already working there? */
async function lookBeforeLoad(): Promise<void> {
  if (!reader || state.status !== 'idle' || cardLent() || Date.now() - lookedAt < 10_000) return;
  for (let i = 0; i < 5; i++) {
    const r = await reader([process.pid, process.ppid], 0);
    if (!watchOn() || state.status !== 'idle') return;
    if (watch.look(r, Date.now())) { loans++; console.log(`[engine] ${watch.guest!.name} works on the graphics card: the local model waits`); return; }
    if (!watch.suspects && !(r && r.othersMiB >= 4500)) break; // nobody works, and no more memory in use than a desktop needs
    await sleep(1000);
  }
  lookedAt = Date.now();
}
/** The person does not want to wait for the other program. */
export const useCardAnyway = (): boolean => { lookedAt = Date.now(); return watch.overrule(); };
setInterval(() => { if (engineDb && (state.status !== 'idle' || watch.guest)) void lookAtCard(engineDb).catch(() => {}); }, WATCH_MS).unref();

let speedKey = '';
let engineLog = '';
let lastTps: number | undefined;
/** After an answer: how fast was it? What is usual is only learned while nobody else is on the card. */
async function measureSpeed(): Promise<void> {
  const file = engineLog, key = speedKey;
  if (!file || !key) return;
  try {
    const f = await fs.promises.open(file, 'r');
    try {
      const { size } = await f.stat();
      const from = Math.max(0, size - 4096);
      const { buffer, bytesRead } = await f.read(Buffer.alloc(4096), 0, 4096, from);
      const tps = lastSpeed(buffer.toString('utf8', 0, bytesRead));
      if (!tps || key !== speedKey) return;
      lastTps = tps;
      if (!watch.guest && !watch.suspects) noteSpeed(key, Math.max(tps, (usualSpeed(key) ?? 0) * 0.5));
    } finally { await f.close(); }
  } catch { /* no log, no speed */ }
}
/** Wait until the card is back. False when it took too long or the caller left. */
export async function waitForCard(gone: () => boolean = () => false, maxMs = Infinity): Promise<boolean> {
  const until = Date.now() + maxMs;
  waiters++;
  try {
    while (cardLent()) {
      if (gone() || Date.now() > until) return false;
      await sleep(250);
    }
    return !gone();
  } finally { waiters--; }
}
export const WARM_WAIT_MS = 45_000;
/** Automatic, with cloud models available: how long a request waits for a loading model before the cloud answers instead. */
export const AUTO_WAIT_MS = 4_000;
export const DRAIN_MS = 60_000;
async function drain(waitMs: number): Promise<void> {
  const until = Date.now() + waitMs;
  while (inflight > 0 && Date.now() < until) await new Promise(r => setTimeout(r, 100));
  if (inflight > 0) throw new LocalLaneError(`${state.model?.name ?? 'the loaded model'} is still answering a request; try again when it is done`, 409);
}
const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));

// ── idle unload + load on request (llama-swap / LM Studio TTL pattern) ─────

let lastUsed = 0;
let engineDb: Db | null = null;
export const idleMinutes = () => { const n = Number(getSetting('hub_engine_idle_min') ?? 15); return Number.isFinite(n) && n >= 0 ? n : 15; };
export function setIdleMinutes(n: number): void { setSetting('hub_engine_idle_min', String(Math.max(0, Math.round(n)))); }
export const touchEngine = () => { lastUsed = Date.now(); };

/** Unload when unused for idleMinutes. Called by a timer; exported for tests. */
export async function checkIdle(now = Date.now()): Promise<boolean> {
  const ttl = idleMinutes();
  const db = engineDb;
  const idle = () => state.status === 'ready' && inflight === 0 && ttl > 0 && now - lastUsed >= ttl * 60_000;
  if (!db || !idle()) return false;
  return serial(async () => {
    if (!idle()) return false; // used while waiting for the queue
    await stopEngine(db);
    return true;
  });
}
setInterval(() => { void checkIdle().catch(() => {}); }, 30_000).unref();

/** Context and partial-offload choice from the last time this model was loaded. */
export function savedChoice(id: string): { context?: number; allowPartial?: boolean; cpu?: boolean; settings?: RunSettings; auto?: boolean } {
  try { return JSON.parse(getSetting('hub_model_choices') || '{}')[id] ?? {}; } catch { return {}; }
}
function saveChoice(id: string, choice: { context: number; allowPartial?: boolean; cpu?: boolean; settings?: RunSettings; auto?: boolean }): void {
  let all: Record<string, unknown> = {};
  try { all = JSON.parse(getSetting('hub_model_choices') || '{}'); } catch { /* reset */ }
  all[id] = choice;
  setSetting('hub_model_choices', JSON.stringify(all));
}

export interface Recommendation { context: number; settings: RunSettings; allowPartial: boolean; fits: boolean; why: string }

/**
 * The settings to suggest for a model on this PC: the largest useful context that fits
 * in GPU memory, then the same with an 8-bit cache, then partly on the CPU.
 */
export function recommendSettings(model: GgufModel, purpose: 'chat' | 'agent', freeMiB: number | null): Recommendation {
  const wanted = (purpose === 'agent' ? [32768, 16384, 8192] : [16384, 8192, 4096]).map(c => Math.min(c, model.maxContext));
  const k = (c: number) => `${Math.round(c / 1024)}k`;
  const what = purpose === 'agent' ? 'enough to read files and keep track of a job' : 'enough for a long conversation';
  if (freeMiB === null) return { context: wanted.at(-1)!, settings: {}, allowPartial: true, fits: false, why: `${k(wanted.at(-1)!)} context. Graphics memory could not be read, so this stays small.` };
  for (const context of wanted) {
    for (const settings of purpose === 'agent' ? [{ kv: 'q8_0' as const }, { kv: 'q4_0' as const }] : [{}, { kv: 'q8_0' as const }]) {
      if (planModel(model, context, freeMiB, settings).fits) {
        return { context, settings, allowPartial: false, fits: true, why: `${k(context)} context, ${what}. Fits fully on your graphics card${settings.kv ? ' with a compact memory cache' : ''}.` };
      }
    }
  }
  // A mixture-of-experts model can park experts in RAM and keep a long context. 64k with an 8-bit cache is what tested best for Qwen4 35B on a 16 GB card.
  if (model.moe) {
    const ram = freeRamMiB() + usedRamMiB;
    for (const context of [65536, 40960, 16384].map(c => Math.min(c, model.maxContext))) {
      const settings: RunSettings = { kv: 'q8_0', moeCpuLayers: model.layers, ...(engineHasMoeCache() ? { moeCacheMiB: 2000 } : {}) };
      const plan = planModel(model, context, freeMiB, fitCard(model, { context, settings }, freeMiB).settings);
      if (plan.fits && plan.ramMiB <= ram * 0.9) return { context, settings, allowPartial: true, fits: false, why: `${k(context)} context, ${what}. It is bigger than your graphics memory, so about ${(plan.ramMiB / 1024).toFixed(0)} GB of it stays in RAM. Tandemind puts as much as fits on the card each time it loads.` };
    }
  }
  const context = wanted.at(-2) ?? wanted[0]!;
  const auto = suggestSettings(model, context, freeMiB, freeRamMiB());
  return { context, settings: auto.settings, allowPartial: true, fits: false, why: `${k(context)} context. This model is bigger than your free graphics memory, so part of it runs on the processor. It works, more slowly.` };
}

// Every named chat request asks "is this a local model?": walk the folders at most every 10 s.
let scanAt = 0; let scanCache: GgufModel[] = [];
function recentScan(): GgufModel[] {
  if (Date.now() - scanAt > 5_000) { scanCache = listModels(); scanAt = Date.now(); }
  return scanCache;
}
/** For polled pages: the folders are walked at most every 5 s. */
export const scanModelsCached = recentScan;

export const defaultLogFile = () => path.join(os.tmpdir(), 'localhub-engine.log');

/**
 * A request named a local model: make sure it is the one running. Starts or swaps
 * to it (with the context it last ran at) and waits for ready. false = not a local model.
 */
export async function ensureLoaded(db: Db, modelId: string, logFile = defaultLogFile(), waitMs = 300_000, purpose: 'chat' | 'agent' = 'chat'): Promise<boolean> {
  const id = modelId.replace(/^local\//, '');
  const until = Date.now() + waitMs;
  let started = false;
  let seenLoans = loans;
  // A job for the agent needs more room than a chat: grow a model that was loaded automatically and is free.
  if (purpose === 'agent' && state.status === 'ready' && state.model?.id === id && inflight === 0) {
    const model = recentScan().find(m => m.id === id);
    const choice = model && await choiceFor(model, 'agent');
    if (model && choice?.auto && (choice.context ?? 0) > (state.context ?? 0)) {
      await loadModel(db, { path: model.path, ...choice }, logFile, undefined, true);
    }
  }
  for (;;) {
    if (state.model?.id === id && state.status === 'ready') { touchEngine(); return true; }
    if (state.status === 'loading') { // join it, whichever model it is
      if (Date.now() > until) throw new LocalLaneError('the local model did not become ready in time', 503);
      await sleep(100);
      continue;
    }
    if (started && state.status === 'idle' && loans !== seenLoans) { // a render took the card during the load
      seenLoans = loans;
      started = false;
      if (!await waitForCard(() => false, Math.max(0, until - Date.now()))) throw new LocalLaneError(CARD_BUSY, 503);
      continue;
    }
    if (started) throw new LocalLaneError(state.error ?? 'the local model did not become ready', 503);
    if (state.status === 'error' && state.model?.id === id && Date.now() - errorAt < 60_000) throw new LocalLaneError(state.error ?? 'the local model did not start', 503);
    const model = recentScan().find(m => m.id === id);
    if (!model) {
      if (state.model?.id === id) throw new LocalLaneError(state.error ?? 'the local model is not available', 503);
      return false;
    }
    await loadModel(db, { path: model.path, ...(await choiceFor(model, purpose)) }, logFile, undefined, true);
    started = state.model?.id === id;
  }
}

/** How to load a model nobody has configured: the way the person last ran it, else what is recommended for this PC, so picking a big model just works. */
type Choice = { context?: number; settings?: RunSettings; allowPartial?: boolean; cpu?: boolean; auto?: boolean; ceiling?: RunSettings };
/** Card memory left alone when layers move there: the desktop and a browser need some too. */
const CARD_SPARE_MIB = 700;
/**
 * The person's settings, with as many experts on the graphics card as fit right now, for this load only.
 * Their number of layers in RAM is the most it may use. Qwen4 35B at 64k on an RTX 4080 SUPER: 41 layers in
 * RAM took 13 GB of it and left 0.6 GB free; 24 layers took 8.4 GB and was 25% faster. The expert cache
 * stays: without it the same model wrote 6 tokens a second instead of about 100.
 */
export function fitCard(model: GgufModel, saved: Choice, freeMiB: number): Choice {
  const parked = Math.min(saved.settings?.moeCpuLayers ?? 0, model.layers);
  let best = saved;
  for (let n = parked - 1; n >= 0; n--) {
    const settings = normalizeSettings({ ...saved.settings, moeCpuLayers: n });
    if (!planModel(model, saved.context ?? 8192, freeMiB - CARD_SPARE_MIB, settings).fits) break; // fewer only need more of the card
    best = { ...saved, settings, ceiling: saved.settings };
  }
  return best;
}

async function choiceFor(model: GgufModel, purpose: 'chat' | 'agent'): Promise<Choice> {
  const saved = savedChoice(model.id);
  // 8k with no settings is what older versions saved by themselves, so it does not count as a choice.
  const chosen = !saved.auto && (saved.cpu || (!!saved.context && saved.context !== 8192) || Object.keys(saved.settings ?? {}).length > 0);
  const gpu = await readGpu();
  if (chosen) return gpu ? fitCard(model, saved, gpu.freeMiB + usedMiB) : saved;
  if (!gpu) return saved;
  const rec = recommendSettings(model, purpose, gpu.freeMiB + usedMiB);
  return fitCard(model, { context: rec.context, settings: rec.settings, allowPartial: rec.allowPartial, auto: true }, gpu.freeMiB + usedMiB);
}

/** Names the hub may route to whatever local model is running. */
const MAY_USE_LOCAL = /^(auto|claude)/i;

/**
 * Call once per inference request, after auth. A local model name loads or swaps to
 * that model; the model then counts as busy until the response closes.
 * Returns the model name to route with.
 */
export async function useLocalModel(db: Db, res: { once(event: 'close', fn: () => void): unknown; destroyed?: boolean }, model: unknown): Promise<string | undefined> {
  const name = typeof model === 'string' ? model : undefined;
  const auto = !name || MAY_USE_LOCAL.test(name);
  const id = auto ? undefined : name.replace(/^local\//, '').replace(/:latest$/, '');
  const purpose = (res as { req?: { headers?: Record<string, unknown> } }).req?.headers?.['x-hub-purpose'] === 'agent' ? 'agent' as const : 'chat' as const;
  const pref = routePref();
  const stayLocal = keepLocal(res, pref);
  // Said at once: waiting for the card would not make the cloud allowed.
  const asked = (res as { req?: { headers?: Record<string, unknown>; body?: { hub_mode?: unknown } } }).req;
  if (pref === 'local-only' && (asked?.headers?.['x-hub-mode'] ?? asked?.body?.hub_mode) === 'cloud') throw new LocalLaneError('Local only is on, so cloud models are off. Change it under Models > On this PC to use them.', 400);
  // Picked by name and not on this PC: it answers from somewhere else, so who has the graphics card does not matter.
  if (id !== undefined && state.model?.id !== id && !recentScan().some(m => m.id === id)) {
    if (pref === 'local-only') throw new LocalLaneError('Local only is on, so cloud models are off. Change it under Models > On this PC to use them.', 400);
    if (!stayLocal) return name;
  }
  // This chat is set to the cloud: the model on this PC is neither started nor waited for.
  if (!stayLocal && askedMode(res) === 'cloud') return name;
  if (id !== undefined || stayLocal || pref !== 'cloud-first' || worksHere(res)) await lookBeforeLoad();
  if (cardLent()) {
    if (id !== undefined || stayLocal) {
      if (!await waitForCard(() => !!res.destroyed, LENT_WAIT_MS)) throw new LocalLaneError(CARD_BUSY, 503);
    } else {
      noteSwitch(res, 'pc-busy');
      return name;
    }
  }
  const local = id !== undefined && await ensureLoaded(db, id, undefined, undefined, purpose);
  if (!local) {
    if (auto) await warmLocal(db, pref, purpose, res, stayLocal);
    else if (pref === 'local-only') throw new LocalLaneError('Local only is on, so cloud models are off. Change it under Models > On this PC to use them.', 400);
    if (pref === 'local-only' && state.status !== 'ready') throw new LocalLaneError('Local only is on, but no local model is running. Load one under Models.', 503);
  }
  if (state.status !== 'ready' || !(local || auto) || res.destroyed) return local ? id : name;
  // No await between the ready check above and this count, so a swap cannot slip in.
  inflight++;
  touchEngine();
  let done = false;
  res.once('close', () => {
    if (done) return;
    done = true;
    inflight--;
    touchEngine();
    if (inflight === 0) setTimeout(() => { void measureSpeed(); }, 200).unref();
  });
  return local ? id : name;
}

const askedMode = (res: object): unknown => {
  const req = (res as { req?: { headers?: Record<string, unknown>; body?: { hub_mode?: unknown } } }).req;
  return req?.headers?.['x-hub-mode'] ?? req?.body?.hub_mode;
};
/** This request names a way of answering that the model on this PC has a part in, whatever the setting for the whole app says. */
const worksHere = (res: object) => ['draft-review', 'cloud-review', 'race', 'escalate'].includes(String(askedMode(res)));

/** Whether this request may not go to a cloud model. Automatic decides by the words, unless the request names its mode. */
function keepLocal(res: object, pref: RoutePref): boolean {
  const req = (res as { req?: { headers?: Record<string, unknown>; body?: { hub_mode?: unknown; messages?: unknown } } }).req;
  // 'smart': this chat is on Automatic, also when the app as a whole is set to something else.
  const smart = req?.headers?.['x-hub-mode'] === 'smart';
  if (req?.headers && (smart || (req.headers['x-hub-mode'] === undefined && req.body?.hub_mode === undefined))) {
    if (looksPrivate(req.body?.messages)) req.headers['x-hub-mode'] = 'private';
    else if (smart && pref === 'cloud-first') req.headers['x-hub-mode'] = 'escalate';
    else if (smart && getSetting('hub_default_mode')) req.headers['x-hub-mode'] = 'off';
    else if (smart) delete req.headers['x-hub-mode'];
  }
  return pref === 'local-only' || (req?.headers?.['x-hub-mode'] ?? req?.body?.hub_mode) === 'private';
}

/** A request that names no model: bring the last model back when the engine is idle (not when you unloaded it yourself). */
async function warmLocal(db: Db, pref: RoutePref, purpose: 'chat' | 'agent', res: object, stayLocal = pref === 'local-only'): Promise<void> {
  // Cloud first leaves the GPU alone, unless the local model is the checker of the cloud's answer.
  if ((pref === 'cloud-first' && !stayLocal && !worksHere(res) && getSetting('hub_default_mode') !== 'cloud-review') || pausedByUser || (state.status === 'ready' && purpose !== 'agent')) return;
  const id = getSetting('hub_last_model');
  if (!id) return;
  if (state.status === 'error' && !stayLocal && Date.now() - warmFailedAt < 60_000) { noteSwitch(res, 'pc-busy'); return; } // do not retry a failing load on every request
  // Plain Automatic can answer from the cloud while the model loads. A request that asked for a mode waits as before.
  const req = (res as { req?: { headers?: Record<string, unknown> } }).req;
  let wait = stayLocal ? 300_000 : WARM_WAIT_MS;
  if (pref === 'local-first' && !req?.headers?.['x-hub-mode'] && !getSetting('hub_default_mode')) {
    const { reviewCandidates } = await import('./hub-modes.js');
    if (reviewCandidates(db).length > 0) wait = AUTO_WAIT_MS;
  }
  try {
    await ensureLoaded(db, id, undefined, wait, purpose);
  } catch (err) {
    noteSwitch(res, engineState().status === 'loading' ? 'pc-loading' : 'pc-busy');
    warmFailedAt = Date.now();
    if (stayLocal) throw err; // the cloud may not answer in this mode
  } // otherwise the request goes on to the cloud while the model keeps loading
}

process.once('exit', () => { child?.kill(); });

/**
 * Load a model if needed and ask it one question: the proof, for the setup page, that a
 * model really answers. Returns what it said and how long it took.
 */
export async function testChat(db: Db, modelId: string): Promise<{ ok: boolean; model: string; answer?: string; ms?: number; error?: string }> {
  const t0 = Date.now();
  scanAt = 0; // a model may have just been downloaded
  try {
    if (!(await ensureLoaded(db, modelId))) return { ok: false, model: modelId, error: 'that model is not on this PC' };
    inflight++;
    try {
      const id = modelId.replace(/^local\//, '');
      const res = await fetch(`${baseUrl()}/chat/completions`, {
        method: 'POST', signal: AbortSignal.timeout(120_000),
        headers: { authorization: `Bearer ${engineKey()}`, 'content-type': 'application/json' },
        body: JSON.stringify({ model: id, max_tokens: 1500, chat_template_kwargs: { enable_thinking: false }, messages: [{ role: 'user', content: 'Reply with one short friendly sentence that includes the word "ready".' }] }),
      });
      if (!res.ok) return { ok: false, model: id, error: `the model answered with an error (${res.status})` };
      const m = ((await res.json()) as { choices?: { message?: { content?: string; reasoning_content?: string } }[] }).choices?.[0]?.message;
      const msg = m?.content?.trim() || undefined;
      if (!msg && m?.reasoning_content) return { ok: false, model: id, error: 'the model only "thought" and gave no answer within the limit' };
      return msg ? { ok: true, model: id, answer: msg, ms: Date.now() - t0 } : { ok: false, model: id, error: 'the model returned an empty answer' };
    } finally { inflight--; touchEngine(); }
  } catch (err) {
    return { ok: false, model: modelId, error: (err as Error).message };
  }
}

export function unloadModel(db: Db, byUser = false): Promise<void> {
  if (byUser) {
    pausedByUser = true;
    if (state.model) droppedModel = { name: state.model.name, path: state.model.path };
  }
  return serial(() => stopEngine(db));
}

/** Stop the server. Only call from inside the queue. */
async function stopEngine(db: Db): Promise<void> {
  generation++;
  const running = child;
  child = null;
  if (running && running.exitCode === null) {
    const gone = new Promise<void>(res => running.once('exit', () => res()));
    running.kill();
    await Promise.race([gone, sleep(10_000)]);
  }
  if (running) setSetting('hub_engine_pid', '');
  // Keep the rows (ranks, stats) but stop routing to a server that is gone.
  db.prepare("UPDATE models SET enabled = 0 WHERE platform = 'custom' AND key_id IN (SELECT id FROM api_keys WHERE base_url = ?)").run(baseUrl());
  db.prepare('UPDATE api_keys SET enabled = 0 WHERE base_url = ?').run(baseUrl());
  usedMiB = 0;
  usedRamMiB = 0;
  state = { status: 'idle' };
}

// ── leftover server from a crashed run ──────────────────────────────────────

const portBusy = () => new Promise<boolean>(resolve => {
  const probe = net.createServer();
  probe.once('error', () => resolve(true));
  probe.listen(PORT, '127.0.0.1', () => probe.close(() => resolve(false)));
});

const imageName = (pid: number) => new Promise<string>(resolve => {
  const [cmd, args] = process.platform === 'win32'
    ? ['tasklist', ['/FI', `PID eq ${pid}`, '/FO', 'CSV', '/NH']]
    : ['ps', ['-p', String(pid), '-o', 'comm=']];
  execFile(cmd as string, args as string[], { timeout: 5000 }, (_err, out) => {
    const first = (out ?? '').trim().split('\n')[0] ?? '';
    resolve(path.basename(first.startsWith('"') ? first.slice(1, first.indexOf('"', 1)) : first));
  });
});

/**
 * Free the engine port. Only a process this hub recorded starting, still running
 * the same program, is stopped; anything else is reported and left alone.
 */
export async function reapOrphan(): Promise<void> {
  if (child || !(await portBusy())) return;
  let saved: { pid?: number; image?: string } = {};
  try { saved = JSON.parse(getSetting('hub_engine_pid') || '{}'); } catch { /* none */ }
  if (saved.pid && saved.image && (await imageName(saved.pid)).toLowerCase() === saved.image.toLowerCase()) {
    try { process.kill(saved.pid); } catch { /* already gone */ }
    for (let i = 0; i < 100 && await portBusy(); i++) await sleep(100);
  }
  if (await portBusy()) throw new LocalLaneError(`port ${PORT} is used by another program; close it, then load again`, 409);
  setSetting('hub_engine_pid', '');
}

/** One tiny completion: a server that answers /health may still not answer a prompt. */
async function smokeTest(id: string): Promise<void> {
  const headers = { authorization: `Bearer ${engineKey()}`, 'content-type': 'application/json' };
  const list = await fetch(`${baseUrl()}/models`, { headers, signal: AbortSignal.timeout(10_000) });
  const served = ((await list.json()) as { data?: { id: string }[] }).data?.map(m => m.id) ?? [];
  if (!served.includes(id)) throw new Error(`the server on port ${PORT} runs ${served.join(', ') || 'nothing'}, not ${id}`);
  const res = await fetch(`${baseUrl()}/chat/completions`, {
    method: 'POST', headers, signal: AbortSignal.timeout(120_000),
    body: JSON.stringify({ model: id, messages: [{ role: 'user', content: 'hi' }], max_tokens: 1 }),
  });
  if (!res.ok) throw new Error(`the model loaded but could not answer a test prompt (${res.status}): ${(await res.text()).slice(0, 200)}`);
}

const baseUrl = () => `http://127.0.0.1:${PORT}/v1`;
export const engineBaseUrl = baseUrl;

function engineKey(): string {
  let key = getSetting('hub_engine_key');
  if (!key) { key = crypto.randomBytes(24).toString('hex'); setSetting('hub_engine_key', key); }
  return key;
}

export interface LoadRequest {
  /** loaded with settings Tandemind picked, not the person */
  /** What the person chose, when these settings are that choice fitted to the card of this moment: this is what is remembered. */ ceiling?: RunSettings; auto?: boolean; path: string; context?: number; allowPartial?: boolean; cpu?: boolean; retried?: boolean; crashes?: number; settings?: RunSettings }

/**
 * Validates and starts the engine; returns once it is spawned. Poll engineState() for
 * the result. Nothing is unloaded unless the new model is expected to fit.
 */
export async function loadModel(db: Db, req: LoadRequest, logFile: string, readyTimeoutMs = 300_000, waitForLoading = false): Promise<EngineState> {
  const engine = findEngine();
  if (!engine) throw new LocalLaneError('no llama-server engine found; set LOCALHUB_ENGINE to its path', 503);
  // Only files the scan lists: the dashboard never names an arbitrary path.
  const model = modelAt(req.path);
  if (!model) throw new LocalLaneError('unknown model file', 404);
  const context = Math.min(Math.max(req.context ?? savedChoice(model.id).context ?? 8192, 512), model.maxContext);
  const settings = normalizeSettings(req.settings ?? savedChoice(model.id).settings);
  req = { ...req, settings };

  const same = () => state.model?.path === model.path && state.context === context && loadedSettings === JSON.stringify(settings) && (state.status === 'loading' || state.status === 'ready');
  const otherLoading = () => state.status === 'loading' && !same();
  if (same()) return state;
  if (otherLoading()) {
    if (waitForLoading) return state;
    throw new LocalLaneError('a model is already loading', 409);
  }
  pausedByUser = false;
  if (inflight > 0) await drain(DRAIN_MS);

  return serial(async () => {
    if (same()) return state;
    if (otherLoading()) {
      if (waitForLoading) return state;
      throw new LocalLaneError('a model is already loading', 409);
    }
    await drain(0); // a request may have started while queued
    engineDb = db;
    await reapOrphan();

    let gpuLayers = req.cpu ? 0 : model.layers + 1;
    const before = req.cpu ? null : await readGpu();
    let note: string | undefined;
    if (!req.cpu && !before) {
      // No NVIDIA tools and the engine lists no GPU either: the only thing that can be checked is the CPU.
      req = { ...req, cpu: true };
      gpuLayers = 0;
      note = 'GPU memory could not be read, so this model runs on the CPU.';
    }
    if (!req.cpu && before) {
      // Checked before unloading: a refused load keeps the current model.
      const plan = planModel(model, context, before.freeMiB + usedMiB, settings);
      if (!plan.fits && !(req.allowPartial && settings.gpuLayers === undefined)) throw notEnough(plan, before.freeMiB + usedMiB);
      checkRam(plan.ramMiB);
    }

    await stopEngine(db);
    const gpu = req.cpu ? null : await readGpu();
    if (gpu) {
      const plan = planModel(model, context, gpu.freeMiB, settings);
      if (!plan.fits && !(req.allowPartial && settings.gpuLayers === undefined)) throw notEnough(plan, gpu.freeMiB);
      gpuLayers = settings.gpuLayers ?? (plan.moeCpuLayers > 0 && plan.fits ? model.layers + 1 : plan.gpuLayers);
    }
    return start(db, engine, model, req, context, gpuLayers, gpu, logFile, readyTimeoutMs, note);
  });
}

/**
 * The person clicked Load. If another model is still loading it is stopped for this one
 * (newest click wins), and started again if this one is refused.
 */
export async function switchTo(db: Db, req: LoadRequest, logFile: string): Promise<EngineState> {
  lentUntil = 0;
  // A plain Load click names no settings: it gets the same ones as loading by itself.
  if (req.context === undefined && req.settings === undefined && !req.cpu) {
    const model = modelAt(req.path);
    if (model) req = { ...req, ...(await choiceFor(model, 'chat')) };
  } else if (!req.cpu) { // chosen settings are fitted to the card too: their layers in RAM are the most it may use
    const model = modelAt(req.path);
    const gpu = model?.moe ? await readGpu() : null;
    if (model && gpu) req = { ...req, ...fitCard(model, { context: req.context, settings: req.settings ?? savedChoice(model.id).settings }, gpu.freeMiB + usedMiB) };
  }
  const previous = state.status === 'loading' && state.model?.path !== req.path ? startedWith : null;
  if (!previous) return loadModel(db, req, logFile);
  await unloadModel(db);
  try {
    return await loadModel(db, req, logFile);
  } catch (err) {
    await loadModel(db, previous, logFile).catch(() => { /* report the refusal the person caused */ });
    throw err;
  }
}

/** Parts kept on the CPU need RAM: refuse with a number instead of letting the machine swap. */
function checkRam(needMiB: number): void {
  if (needMiB <= 0) return;
  const free = freeRamMiB() + usedRamMiB;
  if (needMiB > free * 0.95) throw new LocalLaneError(`the parts kept on the CPU need about ${needMiB} MiB of RAM and ${free} MiB is free. Close other programs, or keep fewer layers on the CPU.`, 409);
}
export const freeRamMiB = () => (Number(process.env.LOCALHUB_RAM_FREE_MIB) > 0 ? Number(process.env.LOCALHUB_RAM_FREE_MIB) : Math.round(os.freemem() / 1048576));
/** Memory the loaded model holds, which a swap would free. */
export const reclaimableMiB = () => usedMiB;

const notEnough = (plan: ReturnType<typeof planLoad>, freeMiB: number) => new LocalLaneError(
  `not enough GPU memory: needs about ${plan.neededMiB} MiB, ${freeMiB} MiB free. ` +
  (plan.gpuLayers > 0 ? `${plan.gpuLayers} of ${plan.totalLayers} layers would fit (slower).` : 'Close other GPU programs first.'), 409);

const CONTEXT_FLOOR = 4096;
const MEMORY_FAILURE = /out of memory|failed to allocate|cudaMalloc failed|unable to allocate|OutOfDeviceMemory/i;

/** llama.cpp's reason for refusing a model, in words that say what to do about it. Null when the log says nothing we recognise. */
export function explainLoadFailure(log: string): string | null {
  if (/invalid ggml type|unknown ggml type/i.test(log)) return 'This model is saved in a custom format that this engine cannot read. Its maker usually provides their own version of llama.cpp for it. Pick another model, or download a standard version of this one (for example Q4_K_M).';
  if (/unknown model architecture/i.test(log)) return 'This model is too new, or too unusual, for the engine on this PC. Update the engine or pick another model.';
  if (/out of memory|cudaMalloc failed|failed to allocate/i.test(log)) return 'There was not enough memory to load this model. Press "Use recommended", pick a smaller context, or close other programs that use the graphics card.';
  return null;
}

function loadTimes(): Record<string, number> {
  try { return JSON.parse(getSetting('hub_load_times') || '{}'); } catch { return {}; }
}

/** The run settings of the model being loaded or running: asking for different ones means a reload. */
let loadedSettings = '';
/** What the running or loading model was started with, so it can be started again. */
let startedWith: LoadRequest | null = null;
const RESTART_BACKOFF_MS = process.env.VITEST ? 20 : 2000;

function start(db: Db, engine: string, model: GgufModel, req: LoadRequest, context: number, gpuLayers: number, gpu: Gpu | null, logFile: string, readyTimeoutMs: number, note?: string): EngineState {
  const args = [
    '-m', model.path, '-c', String(context), '-ngl', String(gpuLayers), '--parallel', '1', '--jinja',
    '--alias', model.id, '--host', '127.0.0.1', '--port', String(PORT), '--api-key', engineKey(),
  ];
  const s = normalizeSettings(req.settings);
  loadedSettings = JSON.stringify(s);
  startedWith = { path: model.path, context, settings: s, allowPartial: req.allowPartial, cpu: req.cpu, auto: req.auto };
  if (s.thinking) args.push('--reasoning', s.thinking);
  if (model.sampling?.temp !== undefined) args.push('--temp', String(model.sampling.temp));
  if (model.sampling?.top_p !== undefined) args.push('--top-p', String(model.sampling.top_p));
  if (model.sampling?.top_k !== undefined) args.push('--top-k', String(model.sampling.top_k));
  if (model.sampling?.min_p !== undefined) args.push('--min-p', String(model.sampling.min_p));
  if (s.kv) args.push('-fa', 'on', '-ctk', s.kv, '-ctv', s.kv);
  if (s.moeCpuLayers) args.push('--n-cpu-moe', String(s.moeCpuLayers));
  if (s.moeCacheMiB && engineHasMoeCache(engine)) args.push('--moe-cache-mib', String(s.moeCacheMiB));
  // Text that was there before (a file being edited) is guessed ahead in long runs: 107 -> 326 tokens a second on the 35B, new text unchanged.
  if (engineKnows('ngram-mod', engine)) args.push('--spec-type', 'ngram-mod');
  // Earlier conversations kept in RAM: as much as is really free, not always up to 8 GB.
  if (engineKnows('--cache-ram N|auto', engine)) args.push('--cache-ram', 'auto');
  if (s.threads) args.push('-t', String(s.threads));
  if (s.batch) args.push('-b', String(s.batch));
  if (model.mmproj) args.push('--mmproj', model.mmproj);
  const table = ngramTable(path.dirname(model.path));
  if (table) args.push('--ple', table, '--lazy-mode', 'on', '-ot', 'per_layer_token_embd=CPU');

  fs.mkdirSync(path.dirname(logFile), { recursive: true });
  const log = fs.openSync(logFile, 'w');
  const script = engine.endsWith('.mjs'); // test double
  const proc = spawn(script ? process.execPath : engine, script ? [engine, ...args] : args,
    { env: engineEnv(engine), stdio: ['ignore', log, log], windowsHide: true });
  fs.closeSync(log);
  child = proc;
  // The model may use every core, but the window and the person's other programs go first.
  if (proc.pid) try { os.setPriority(proc.pid, os.constants.priority.PRIORITY_BELOW_NORMAL); } catch { /* then it runs as any other program */ }
  if (proc.pid) setSetting('hub_engine_pid', JSON.stringify({ pid: proc.pid, image: path.basename(script ? process.execPath : engine) }));
  const mine = generation;
  const info = { model: { id: model.id, name: model.name, path: model.path, hasVision: !!model.mmproj }, gpuLayers, totalLayers: model.layers + 1, context, ...(note ? { note } : {}) };
  const startedAt = Date.now();
  engineLog = logFile;
  speedKey = measureKey(model.path, context, s);
  lastTps = undefined;
  const expectedMs = loadTimes()[model.id];
  state = { status: 'loading', ...info, startedAt, ...(expectedMs ? { expectedMs } : {}) };

  const fail = (error: string) => {
    // The first reason wins: killing the server raises its own exit event.
    if (mine !== generation || state.status === 'error') return;
    proc.kill();
    child = null;
    state = { status: 'error', ...info, error };
    errorAt = Date.now();
  };
  proc.on('error', err => fail(`engine did not start: ${err.message}`));
  proc.on('exit', code => {
    if (mine !== generation) return;
    const lines = (() => { try { return fs.readFileSync(logFile, 'utf8').trim().split('\n'); } catch { return []; } })();
    const tail = lines.slice(-4).join('\n').slice(-600);
    // It was running and then died (driver reset, another program took the VRAM): start it again with the same
    // settings, twice at most per load, waiting a little longer each time. ponytail: the count lives on the load
    // request, so it is never reset by a long healthy stretch; upgrade to a time window if that matters.
    if (state.status === 'ready' && (req.crashes ?? 0) < 2) {
      const n = (req.crashes ?? 0) + 1;
      const next = ++generation;
      child = null;
      const again = `The engine stopped unexpectedly (exit ${code}) and is starting again (${n} of 2).`;
      state = { status: 'loading', ...info, note: again, startedAt: Date.now() };
      setTimeout(() => {
        if (generation !== next) return; // stopped or replaced while waiting
        start(db, engine, model, { ...req, crashes: n }, context, gpuLayers, gpu, logFile, readyTimeoutMs, again);
      }, RESTART_BACKOFF_MS * n);
      return;
    }
    // Ran out of GPU memory while starting: one more try with half the context, then stop.
    const half = Math.floor(context / 2 / 256) * 256;
    if (state.status === 'loading' && !req.retried && half >= CONTEXT_FLOOR && MEMORY_FAILURE.test(lines.slice(-40).join('\n'))) {
      generation++;
      child = null;
      start(db, engine, model, { ...req, context: half, retried: true }, half, gpuLayers, gpu, logFile, readyTimeoutMs,
        `The GPU ran out of memory at ${Math.round(context / 1024)}k context, so it was lowered to ${Math.round(half / 1024)}k.`);
      return;
    }
    let whole = tail;
    try { whole = fs.readFileSync(logFile, 'utf8'); } catch { /* keep the tail */ }
    fail(explainLoadFailure(whole) ?? `engine stopped (exit ${code}). ${tail}`);
    db.prepare('UPDATE api_keys SET enabled = 0 WHERE base_url = ?').run(baseUrl());
  });

  void (async () => {
    const until = Date.now() + readyTimeoutMs;
    while (mine === generation && state.status === 'loading') {
      if (Date.now() > until) return fail('the model did not become ready in time');
      try {
        const res = await fetch(`http://127.0.0.1:${PORT}/health`, { signal: AbortSignal.timeout(2000) });
        if (res.ok && mine === generation && proc.exitCode === null) {
          try { await smokeTest(model.id); } catch (err) { return fail((err as Error).message); }
          if (mine !== generation || proc.exitCode !== null) return;
          // A new server starts clean: the dead one's failures must not keep it benched.
          clearCooldownsForKey((await connectLocalBackend(db, { baseUrl: baseUrl(), apiKey: engineKey(), models: [model.id], visionModels: model.mmproj ? [model.id] : [] })).keyId);
          const after = gpu && await readGpu();
          if (mine === generation) {
            // Measured when possible, else the estimate without the safety margin.
            const measured = gpu && after && gpu.freeMiB > after.freeMiB ? gpu.freeMiB - after.freeMiB : undefined;
            usedMiB = measured ?? (gpu ? Math.round((planModel(model, context, gpu.freeMiB, s).neededMiB - MARGIN_MIB) * (gpuLayers / (model.layers + 1))) : 0);
            usedRamMiB = gpu ? planModel(model, context, gpu.freeMiB, s).ramMiB : 0;
            if (measured && gpuLayers === model.layers + 1) saveMeasured(model.path, context, measured, s);
            state = { status: 'ready', ...info, vramMiB: usedMiB };
            touchEngine();
            saveChoice(model.id, { context, allowPartial: req.allowPartial, cpu: req.cpu, settings: req.ceiling ?? s, ...(req.auto ? { auto: true } : {}) });
            setSetting('hub_last_model', model.id);
            setSetting('hub_load_times', JSON.stringify({ ...loadTimes(), [model.id]: Date.now() - startedAt }));
          }
          return;
        }
      } catch { /* not up yet */ }
      await new Promise(res => setTimeout(res, 700));
    }
  })().catch(err => fail(String(err?.message ?? err)));

  return state;
}
