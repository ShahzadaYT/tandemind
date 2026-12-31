import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import sharp from 'sharp';
import type { Db } from '../db/types.js';
import { docxText, pptxText, xlsxText } from '../lib/office-text.js';
import { installWhisper, run, transcribeLocally, whisperInstalled, type Segment } from './local-whisper.js';
import { routePref } from './route-pref.js';
import { MAX_TRANSCRIPTION_BYTES, runTranscription } from './media.js';
import { sha256File } from './downloader.js';
import { getIngested, storeAttachment, storeIngested, toRef } from './playground-attachments.js';

// Turns any attached file into what a model can read: pictures (resized), or text.
// Files come in on disk and are handled one by one, so a long video never sits in RAM.

export type AttachmentKind = 'image' | 'video' | 'document' | 'code' | 'audio';
export interface VideoFrame { sha256: string; ref: string; url: string; timestampSec: number }
export interface IngestedAttachment {
  id: string; ref: string; kind: AttachmentKind; filename: string; mime: string; sizeBytes: number; estimatedTokens: number;
  previewUrl?: string; width?: number; height?: number;
  durationSec?: number; frames?: VideoFrame[]; transcript?: string;
  extractedText?: string; pageCount?: number; truncated?: boolean; warnings?: string[];
}
export class IngestError extends Error {}

const set = (s: string) => new Set(s.split(' '));
const IMAGE = set('png jpg jpeg webp gif bmp heic heif avif tif tiff');
const VIDEO = set('mp4 mov webm mkv avi m4v');
const AUDIO = set('mp3 wav m4a ogg oga opus flac aac wma');
const OFFICE = set('pdf docx xlsx pptx');
const TABLE = set('csv tsv txt md markdown log rtf');
const CODE = set('ts tsx js jsx mjs cjs py rs go java kt swift cpp cc cxx c h hpp cs rb php lua r scala dart json jsonl yaml yml toml ini cfg conf xml svg sql sh bash ps1 bat cmd html htm css scss less vue svelte graphql proto diff patch srt vtt tex');
const OLD_OFFICE: Record<string, string> = { doc: 'Word: save it as .docx', xls: 'Excel: save it as .xlsx', ppt: 'PowerPoint: save it as .pptx' };
/** What the file picker offers; the client asks for this list instead of keeping its own. */
export const ACCEPTED_EXTENSIONS = [...IMAGE, ...VIDEO, ...AUDIO, ...OFFICE, ...TABLE, ...CODE];

const MAX_TEXT = 200_000; // about 50k tokens: more than this never fits next to an answer in 64k
const FRAME_EDGE = 768;
const attachmentUrl = (sha: string) => `/api/conversations/attachments/${sha}`;
const textTokens = (s: string) => Math.ceil(s.length / 3.6);
const imageTokens = (w: number, h: number) => Math.ceil(w / 28) * Math.ceil(h / 28);
export const extensionOf = (name: string) => path.extname(name).slice(1).toLowerCase();
export const clock = (s: number) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`;

export function kindOf(filename: string): AttachmentKind | null {
  const ext = extensionOf(filename);
  return IMAGE.has(ext) ? 'image' : VIDEO.has(ext) ? 'video' : AUDIO.has(ext) ? 'audio' : OFFICE.has(ext) || TABLE.has(ext) ? 'document'
    : CODE.has(ext) || /^(dockerfile|makefile|\.gitignore|\.editorconfig)$/i.test(filename) ? 'code' : null;
}

/** Where to look in a video: the middle of 6 to 12 equal parts, 16 past ten minutes. */
export function frameTimes(duration: number): number[] {
  const n = duration > 600 ? 16 : Math.max(6, Math.min(12, Math.round(duration / 8)));
  return Array.from({ length: n }, (_, i) => Math.round(((i + 0.5) * duration / n) * 100) / 100);
}

const clip = (text: string) => (text.length > MAX_TEXT ? { extractedText: text.slice(0, MAX_TEXT), truncated: true } : { extractedText: text });
const SAFE_INPUT = ['-v', 'error', '-nostdin', '-protocol_whitelist', 'file,pipe'];

async function shrink(input: string | Buffer, edge: number, maxBytes: number) {
  for (let size = edge, quality = 85; ; size = Math.round(size * 0.8), quality = Math.max(55, quality - 8)) {
    const { data, info } = await sharp(input, { limitInputPixels: 200_000_000 }).rotate().resize(size, size, { fit: 'inside', withoutEnlargement: true })
      .flatten({ background: '#fff' }).jpeg({ quality, mozjpeg: true }).toBuffer({ resolveWithObject: true });
    if (data.length <= maxBytes || size < 300) return { data, width: info.width, height: info.height };
  }
}

async function image(db: Db, file: string, filename: string, local: boolean) {
  const [edge, cap] = local ? [1536, 2_500_000] : [1024, 1_200_000];
  let out: Awaited<ReturnType<typeof shrink>>;
  try { out = await shrink(file, edge, cap); } catch {
    // sharp cannot open bmp and most phone heic files; ffmpeg can.
    const png = `${file}.png`;
    try { await run('ffmpeg', [...SAFE_INPUT, '-i', file, '-frames:v', '1', '-y', png], 30_000); out = await shrink(png, edge, cap); }
    catch { throw new IngestError(`${filename} could not be opened as a picture.`); } finally { fs.rmSync(png, { force: true }); }
  }
  const id = storeAttachment(db, 'image/jpeg', out.data, Date.now(), filename);
  return { id, mime: 'image/jpeg', previewUrl: attachmentUrl(id), width: out.width, height: out.height, estimatedTokens: imageTokens(out.width, out.height) };
}

/** Speech in a file: this PC first; a cloud service only when the person lets chats go there. */
async function speech(file: string, seconds: number, warnings: string[], here: boolean): Promise<string | undefined> {
  const show = (segments: Segment[]) => segments.map(s => `[${clock(s.start)}] ${s.text}`).join('\n');
  try {
    if (seconds > 600) warnings.push('Only the first 10 minutes of sound were written out.');
    if (whisperInstalled()) return show((await transcribeLocally(file)).segments);
    if (here || routePref() === 'local-only') {
      installWhisper();
      warnings.push('The speech was not written out: speech recognition is being downloaded to this PC now. Attach the file again in a minute.');
      return undefined;
    }
    const mp3 = `${file}.mp3`;
    try {
      await run('ffmpeg', [...SAFE_INPUT, '-i', file, '-vn', '-t', '600', '-ac', '1', '-ar', '16000', '-b:a', '48k', '-y', mp3], 120_000);
      const bytes = fs.readFileSync(mp3);
      if (bytes.length > MAX_TRANSCRIPTION_BYTES) throw new Error('the sound is too long');
      const r = await runTranscription('auto', { file: bytes, filename: 'sound.mp3', mimeType: 'audio/mpeg', responseFormat: 'verbose_json' });
      const segments = (r.segments ?? []).filter((s): s is Segment => typeof (s as Segment)?.start === 'number' && typeof (s as Segment)?.text === 'string');
      return segments.length ? show(segments) : r.text;
    } finally { fs.rmSync(mp3, { force: true }); }
  } catch (err) {
    warnings.push(`The speech could not be written out: ${(err as Error).message}`);
    return undefined;
  }
}

async function probe(file: string, filename: string): Promise<{ duration: number; hasVideo: boolean; hasAudio: boolean }> {
  try {
    const p = JSON.parse(await run('ffprobe', ['-v', 'error', '-protocol_whitelist', 'file,pipe', '-show_entries', 'format=duration:stream=codec_type', '-of', 'json', file], 20_000)) as { format?: { duration?: string }; streams?: { codec_type: string }[] };
    const has = (t: string) => !!p.streams?.some(s => s.codec_type === t);
    return { duration: Number(p.format?.duration) || 0, hasVideo: has('video'), hasAudio: has('audio') };
  } catch (err) {
    throw new IngestError(/not installed/.test((err as Error).message) ? 'Video and sound need FFmpeg on this PC, and it was not found.' : `${filename} could not be opened: the file looks damaged.`);
  }
}

async function video(db: Db, file: string, filename: string, warnings: string[], here: boolean) {
  const { duration, hasVideo, hasAudio } = await probe(file, filename);
  if (!hasVideo) return { kind: 'audio' as const, ...(await audio(file, filename, warnings, here)) };
  const frames: VideoFrame[] = [];
  let width = 0, height = 0;
  for (const t of frameTimes(duration)) {
    const jpg = `${file}.${t}.jpg`;
    try {
      await run('ffmpeg', [...SAFE_INPUT, '-ss', String(t), '-i', file, '-frames:v', '1', '-vf', `scale='min(${FRAME_EDGE},iw)':-2`, '-q:v', '4', '-y', jpg], 30_000);
      if (!fs.existsSync(jpg)) continue; // past the last picture of a very short clip
      const bytes = fs.readFileSync(jpg);
      if (!width) ({ width = 0, height = 0 } = await sharp(bytes).metadata());
      const sha = storeAttachment(db, 'image/jpeg', bytes, Date.now(), filename);
      if (!frames.some(f => f.sha256 === sha)) frames.push({ sha256: sha, ref: toRef(sha), url: attachmentUrl(sha), timestampSec: t });
    } finally { fs.rmSync(jpg, { force: true }); }
  }
  if (!frames.length) throw new IngestError(`No pictures could be read from ${filename}.`);
  const transcript = hasAudio ? await speech(file, duration, warnings, here) : undefined;
  return { durationSec: duration, width, height, frames, transcript, previewUrl: frames[0].url, estimatedTokens: frames.length * imageTokens(width, height) + textTokens(transcript ?? '') };
}

async function audio(file: string, filename: string, warnings: string[], here: boolean) {
  const { duration, hasAudio } = await probe(file, filename);
  if (!hasAudio) throw new IngestError(`${filename} has no sound in it.`);
  const transcript = await speech(file, duration, warnings, here);
  return { durationSec: duration, transcript, estimatedTokens: textTokens(transcript ?? '') };
}

async function documentText(file: string, filename: string, warnings: string[]) {
  const ext = extensionOf(filename);
  const bytes = fs.readFileSync(file);
  try {
    if (ext === 'pdf') {
      const { extractText, getDocumentProxy } = await import('unpdf');
      const { totalPages, text } = await extractText(await getDocumentProxy(new Uint8Array(bytes)), { mergePages: false });
      const body = text.map((t, i) => `Page ${i + 1}\n${t.trim()}`).join('\n\n');
      if (text.join('').trim().length < 50 * totalPages) warnings.push('This PDF is mostly pictures (a scan), so little or no text could be read. Attach screenshots of the pages instead.');
      return { ...clip(body), pageCount: totalPages };
    }
    if (ext === 'docx') return clip(docxText(bytes));
    if (ext === 'pptx') { const p = pptxText(bytes); return { ...clip(p.text), pageCount: p.slides }; }
    if (ext === 'xlsx') { const x = xlsxText(bytes); const c = clip(x.text); return { ...c, pageCount: x.sheets, truncated: c.truncated || x.truncated || undefined }; }
  } catch (err) { throw new IngestError(`${filename} could not be read: ${(err as Error).message}`); }
  const utf16 = bytes[0] === 0xff && bytes[1] === 0xfe;
  if (!utf16 && bytes.subarray(0, 8192).includes(0)) throw new IngestError(`${filename} is not a text file.`);
  return clip(bytes.toString(utf16 ? 'utf16le' : 'utf8').replace(/^\uFEFF/, ''));
}

/** Read one uploaded file. The caller deletes it. here: it belongs to a Private chat, so nothing of it goes to a cloud service. */
export async function ingestFile(db: Db, file: string, filename: string, mime: string, local: boolean, here = false): Promise<IngestedAttachment> {
  const kind = kindOf(filename);
  if (!kind) {
    const old = OLD_OFFICE[extensionOf(filename)];
    throw new IngestError(old ? `${filename} is an old Office file. Open it in ${old}, then attach that.` : `${filename}: this kind of file cannot be attached.`);
  }
  const sizeBytes = fs.statSync(file).size;
  if (!sizeBytes) throw new IngestError(`${filename} is empty.`);
  if (kind === 'image') {
    const made = await image(db, file, filename, local);
    return { ...made, ref: toRef(made.id), kind, filename, sizeBytes };
  }
  const id = await sha256File(file);
  // The same file again: everything read the first time is still stored.
  const known = getIngested(db, id) as IngestedAttachment | undefined;
  if (known && !known.warnings?.length) return { ...known, filename };
  const warnings: string[] = [];
  const base = { id, ref: toRef(id), kind, filename, mime: mime || 'application/octet-stream', sizeBytes };
  let out: IngestedAttachment;
  if (kind === 'video') out = { ...base, ...(await video(db, file, filename, warnings, here)) };
  else if (kind === 'audio') out = { ...base, ...(await audio(file, filename, warnings, here)) };
  else { const doc = await documentText(file, filename, warnings); out = { ...base, ...doc, estimatedTokens: textTokens(doc.extractedText) }; }
  if (out.truncated) warnings.push('This file is long: only the first part is sent.');
  if (warnings.length) out.warnings = warnings;
  storeIngested(db, out);
  return out;
}

/** A private folder for the uploads of one request. */
export const uploadFolder = () => fs.mkdtempSync(path.join(os.tmpdir(), 'tandemind-files-'));
