import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DownloadError, downloadVerified } from './downloader.js';
import { hubDataDir } from './engine-install.js';

// Speech to text on this PC: whisper.cpp's CPU build, started for one clip and gone
// again. It never touches the graphics card and holds no RAM between clips.
// Measured on a Ryzen 9900X (2026-12-29), 29 s of speech: Parakeet 1.0 s, Whisper small 1.9 s, with
// the same number of wrong words. Parakeet knows 25 European languages, Whisper nearly all.

/** Both files are pinned by checksum; whisper.cpp does not ship a Windows file with every release. */
const PROGRAM = {
  url: 'https://github.com/ggml-org/whisper.cpp/releases/download/v1.9.2/whisper-bin-x64.zip',
  size: 8_194_445, sha256: '49dcc16de826f20bd53d44f947a1ae49dfa81f86cad67a64d80820cb192d674a',
};
const MODELS = {
  fast: {
    name: 'ggml-parakeet-tdt-0.6b-v3-q4_0.bin', program: 'parakeet-cli.exe', url: 'https://huggingface.co/ggml-org/parakeet-GGUF/resolve/main/ggml-parakeet-tdt-0.6b-v3-q4_0.bin',
    size: 355_615_679, sha256: 'aa7fe2f5fb47d863ca23e8b1d490632d63a2599f515268b6d6bd656158dad45e',
  },
  all: {
    name: 'ggml-small-q5_1.bin', program: 'whisper-cli.exe', url: 'https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-small-q5_1.bin',
    size: 190_085_487, sha256: 'ae85e4a935d7a567bd102fe55afc16bb595bdb618e11b2fc7591bc08120411bb',
  },
};
/** `fast`: 25 European languages. `all`: every language Whisper knows, about half as fast. */
export type SpeechModel = keyof typeof MODELS;

const dir = () => path.join(hubDataDir(), 'whisper');
const modelPath = (kind: SpeechModel) => path.join(dir(), 'models', MODELS[kind].name);
/** The one that is installed: installing the other kind replaces it. LOCALHUB_WHISPER_MODEL names a Whisper file. */
function installedModel(): { kind: SpeechModel; file: string } | null {
  const set = process.env.LOCALHUB_WHISPER_MODEL;
  if (set !== undefined) return fs.existsSync(set) ? { kind: 'all', file: set } : null;
  const kind = (['fast', 'all'] as const).find(k => fs.existsSync(modelPath(k)));
  return kind ? { kind, file: modelPath(kind) } : null;
}
function programFile(kind: SpeechModel): string | null {
  const exe = MODELS[kind].program;
  return [kind === 'all' ? process.env.LOCALHUB_WHISPER : undefined, path.join(dir(), 'Release', exe), path.join(dir(), exe)].find((p): p is string => !!p && fs.existsSync(p)) ?? null;
}

let downloading: { bytes: number; total: number } | null = null;
let problem: string | undefined;
export const whisperInstalled = (): boolean => { const m = installedModel(); return !!m && !!programFile(m.kind); };
export const whisperStatus = () => {
  const kind = installedModel()?.kind ?? 'fast';
  return {
    installed: whisperInstalled(), kind, model: MODELS[kind].name, supported: process.platform === 'win32', downloading, error: problem,
    downloadBytes: { fast: PROGRAM.size + MODELS.fast.size, all: PROGRAM.size + MODELS.all.size },
  };
};

export function run(cmd: string, args: string[], timeout: number, signal?: AbortSignal): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile(cmd, args, { timeout, signal, windowsHide: true, maxBuffer: 32 << 20 }, (err, stdout, stderr) =>
      err ? reject(new Error((err as NodeJS.ErrnoException).code === 'ENOENT' ? `${path.basename(cmd)} is not installed on this PC.` : `${path.basename(cmd)}: ${String(stderr || err.message).trim().slice(-300)}`)) : resolve(stdout));
  });
}

/** Starts the download and returns; whisperStatus() shows how far it is. */
export function installWhisper(kind: SpeechModel = 'fast'): void {
  if (downloading || (installedModel()?.kind === kind && programFile(kind))) return;
  if (process.platform !== 'win32') { problem = 'Automatic install is only built for Windows. Set LOCALHUB_WHISPER and LOCALHUB_WHISPER_MODEL.'; return; }
  problem = undefined;
  const model = MODELS[kind];
  const program = programFile(kind) ? 0 : PROGRAM.size;
  const total = program + model.size;
  downloading = { bytes: 0, total };
  void (async () => {
    try {
      if (program) {
        const zip = path.join(dir(), 'whisper.zip');
        await downloadVerified({ ...PROGRAM, dest: zip, onProgress: p => { downloading = { bytes: p.bytes, total }; } });
        await run(path.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'tar.exe'), ['-xf', zip, '-C', dir()], 60_000);
        fs.rmSync(zip, { force: true });
        if (!programFile(kind)) throw new Error(`the download did not contain ${model.program}`);
      }
      await downloadVerified({ url: model.url, size: model.size, sha256: model.sha256, dest: modelPath(kind), onProgress: p => { downloading = { bytes: program + p.bytes, total }; } });
      fs.rmSync(modelPath(kind === 'fast' ? 'all' : 'fast'), { force: true });
    } catch (err) {
      problem = err instanceof DownloadError && err.kind === 'network' ? 'The download stopped: check the internet connection and try again.' : (err as Error).message;
    } finally { downloading = null; }
  })();
}

export interface Segment { start: number; end: number; text: string }

/** Where to cut a long recording: in the last pause before each 20 s, so no word is split. */
export function cutPoints(pauses: number[], seconds: number, longest = 20): number[] {
  const cuts: number[] = [];
  for (let at = 0; at + longest < seconds;) cuts.push(at = pauses.filter(p => p > at + longest / 4 && p <= at + longest).at(-1) ?? at + longest);
  return cuts;
}

/** Parakeet slows down sharply on long sound, so it gets short pieces: one line of text comes back for each. */
async function parakeet(program: string, model: string, wav: string, threads: string, signal?: AbortSignal): Promise<Segment[]> {
  const seconds = (fs.statSync(wav).size - 44) / 32_000;
  let cuts: number[] = [];
  if (seconds > 20) {
    const out = await run('ffmpeg', ['-v', 'error', '-nostdin', '-i', wav, '-af', 'silencedetect=n=-35dB:d=0.25,ametadata=print:file=-', '-f', 'null', '-'], 120_000, signal);
    const times = (key: string) => [...out.matchAll(new RegExp(`silence_${key}=([\\d.]+)`, 'g'))].map(m => Number(m[1]));
    const ends = times('end');
    cuts = cutPoints(times('start').flatMap((s, i) => (ends[i] === undefined ? [] : [(s + ends[i]!) / 2])), seconds);
  }
  let files = [wav];
  if (cuts.length) {
    const part = (n: number | string) => path.join(path.dirname(wav), `part${n}.wav`);
    await run('ffmpeg', ['-v', 'error', '-nostdin', '-i', wav, '-f', 'segment', '-segment_times', cuts.map(c => c.toFixed(2)).join(','), '-c', 'copy', part('%d')], 120_000, signal);
    files = [...cuts.keys(), cuts.length].map(part).filter(f => fs.existsSync(f));
  }
  const lines = (await run(program, ['-m', model, '-t', threads, '-ng', ...files], 600_000, signal)).split(/\r?\n/);
  return files.map((_, i) => ({ start: cuts[i - 1] ?? 0, end: cuts[i] ?? seconds, text: (lines[i] ?? '').trim() })).filter(s => s.text);
}

let queue: Promise<unknown> = Promise.resolve();
/** One clip at a time, on half the cores, so speech never slows the PC down. */
export function transcribeLocally(input: string | Buffer, opts: { language?: string; signal?: AbortSignal } = {}): Promise<{ text: string; segments: Segment[] }> {
  const job = queue.then(async () => {
    const model = installedModel();
    const program = model && programFile(model.kind);
    if (!program) throw new Error('Speech recognition on this PC is not installed yet.');
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'tandemind-speech-'));
    try {
      let source = input as string;
      if (typeof input !== 'string') { source = path.join(tmp, 'clip'); fs.writeFileSync(source, input); }
      const wav = path.join(tmp, 'clip.wav');
      await run('ffmpeg', ['-v', 'error', '-nostdin', '-protocol_whitelist', 'file,pipe', '-i', source, '-vn', '-t', '600', '-ac', '1', '-ar', '16000', '-c:a', 'pcm_s16le', '-y', wav], 120_000, opts.signal);
      const threads = String(Math.max(2, Math.min(8, Math.floor(os.cpus().length / 2))));
      if (model.kind === 'fast') {
        const segments = await parakeet(program, model.file, wav, threads, opts.signal);
        return { text: segments.map(s => s.text).join(' '), segments };
      }
      await run(program, ['-m', model.file, '-f', wav, '-ng', '-t', threads, '-l', opts.language ?? 'auto', '-oj', '-of', path.join(tmp, 'out'), '-np'], 600_000, opts.signal);
      const out = JSON.parse(fs.readFileSync(path.join(tmp, 'out.json'), 'utf8')) as { transcription?: { offsets: { from: number; to: number }; text: string }[] };
      const segments = (out.transcription ?? []).map(s => ({ start: s.offsets.from / 1000, end: s.offsets.to / 1000, text: s.text.trim() }))
        .filter(s => s.text && !/^[[(][^\])]*[\])]$/.test(s.text)); // "[BLANK_AUDIO]", "(music)": not speech
      return { text: segments.map(s => s.text).join(' '), segments };
    } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
  });
  queue = job.catch(() => undefined);
  return job;
}
