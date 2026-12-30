import { spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { getDb } from '../db/index.js';
import { getAppVersion } from '../lib/app-version.js';
import { createBackup } from './backups.js';

// Updates for Tandemind itself, from the public releases of its own GitHub repository,
// checked against the SHA-256 GitHub publishes for the file.
// Nothing is downloaded until a button is pressed. A release is tagged v<version> and
// carries the Windows installer; the version compared is the running app's own.

const REPO = 'ShahzadaYT/tandemind';
const TEMP_PREFIX = 'tandemind-update-';

interface Asset { name: string; browser_download_url: string; digest?: string; size?: number }
interface Release { tag: string; assets: Asset[] }
export interface UpdateCheck { current: string; latest: string; tag: string; newer: boolean }
export interface UpdateProgress { phase: 'idle' | 'downloading' | 'installing' | 'failed'; percent: number; error?: string }

let progress: UpdateProgress = { phase: 'idle', percent: 0 };
let running: Promise<{ tag: string }> | null = null;
export const updateProgress = (): UpdateProgress => progress;

function parts(version: string): number[] {
  const m = /^v?(\d+)\.(\d+)\.(\d+)$/.exec(version.trim());
  if (!m) throw new Error(`"${version}" is not a version number, so it cannot be compared.`);
  return m.slice(1).map(Number);
}

function compare(tag: string): UpdateCheck {
  const current = getAppVersion() ?? '';
  const [mine, theirs] = [parts(current), parts(tag)];
  const at = theirs.findIndex((n, i) => n !== mine[i]);
  return { current, latest: tag.trim().replace(/^v/, ''), tag, newer: at >= 0 && theirs[at]! > mine[at]! };
}

async function latestRelease(get: typeof fetch): Promise<Release> {
  const res = await get(`https://api.github.com/repos/${REPO}/releases/latest`, {
    headers: { accept: 'application/vnd.github+json', 'user-agent': 'Tandemind' }, signal: AbortSignal.timeout(15_000),
  }).catch(() => { throw new Error('Could not reach GitHub. Check your internet connection and try again.'); });
  if (res.status === 403 || res.status === 429) throw new Error('GitHub is limiting requests from this network. Try again in an hour.');
  if (!res.ok) throw new Error(`GitHub did not give the newest version (HTTP ${res.status}).`);
  const body = await res.json() as { tag_name?: string; assets?: Asset[] };
  return { tag: String(body.tag_name ?? ''), assets: body.assets ?? [] };
}

export async function checkForUpdate(get: typeof fetch = fetch): Promise<UpdateCheck> {
  return compare((await latestRelease(get)).tag);
}

async function download(release: Release, get: typeof fetch): Promise<string> {
  const asset = release.assets.find(a => a.name.toLowerCase().endsWith('.exe'));
  if (!asset) throw new Error(`Release ${release.tag} has no Windows installer attached.`);
  const expected = /^sha256:([0-9a-f]{64})$/i.exec(asset.digest ?? '')?.[1];
  if (!expected) throw new Error('GitHub lists no checksum for this installer, so it was not downloaded.');
  if (!asset.browser_download_url.startsWith(`https://github.com/${REPO}/releases/download/`)) throw new Error('The installer is not hosted where it should be, so it was not downloaded.');
  const res = await get(asset.browser_download_url, { signal: AbortSignal.timeout(30 * 60_000) });
  if (!res.ok || !res.body) throw new Error(`The download failed (HTTP ${res.status}).`);
  const total = asset.size || Number(res.headers.get('content-length')) || 0;
  const chunks: Uint8Array[] = [];
  const hash = createHash('sha256');
  let got = 0;
  for await (const chunk of res.body as unknown as AsyncIterable<Uint8Array>) {
    chunks.push(chunk); hash.update(chunk); got += chunk.length;
    progress = { phase: 'downloading', percent: total ? Math.min(100, Math.floor(got / total * 100)) : 0 };
  }
  if (hash.digest('hex') !== expected.toLowerCase()) throw new Error('The downloaded installer does not match its checksum, so it was not opened.');
  // Installers of earlier updates are about 100 MB each.
  for (const old of fs.readdirSync(os.tmpdir()).filter(n => n.startsWith(TEMP_PREFIX))) {
    try { fs.rmSync(path.join(os.tmpdir(), old), { recursive: true, force: true }); } catch { /* still in use */ }
  }
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), TEMP_PREFIX)), path.basename(asset.name));
  fs.writeFileSync(file, Buffer.concat(chunks));
  return file;
}

interface Steps { get?: typeof fetch; backup?: () => void; launch?: (file: string) => void }

/** Download, check, back the database up, then start the installer, which closes and reopens the app. */
export function installUpdate(steps: Steps = {}): Promise<{ tag: string }> {
  // Two windows can press the button; both follow the one download.
  running ??= run(steps).catch(e => {
    progress = { phase: 'failed', percent: 0, error: e instanceof Error ? e.message : String(e) };
    throw e;
  }).finally(() => { running = null; });
  return running;
}

async function run({ get = fetch, backup = () => { createBackup(getDb(), { source: 'pre-update' }); }, launch = launchInstaller }: Steps): Promise<{ tag: string }> {
  progress = { phase: 'downloading', percent: 0 };
  const release = await latestRelease(get);
  if (!compare(release.tag).newer) throw new Error('You already have the newest version.');
  const file = await download(release, get);
  try { backup(); } catch (e) {
    throw new Error(`Your data could not be saved first, so nothing was installed: ${e instanceof Error ? e.message : String(e)}`);
  }
  progress = { phase: 'installing', percent: 100 };
  launch(file);
  return { tag: release.tag };
}

type Start = (file: string, args: string[]) => Pick<ChildProcess, 'on' | 'unref'>;
const start: Start = (file, args) => spawn(file, args, { detached: true, stdio: 'ignore' });

/**
 * The installer closes this app, so code that still runs after it ended means it did not
 * install. It crashed on start once in 15 installs of 1.5.0 (NSIS System.dll, 30 December 2026)
 * and worked when started again, so it gets one more try.
 */
export function launchInstaller(file: string, spawnFile: Start = start, triesLeft = 1): void {
  let ended = false;
  const failed = (why: string) => {
    if (ended) return;
    ended = true;
    if (triesLeft > 0) return launchInstaller(file, spawnFile, triesLeft - 1);
    progress = { phase: 'failed', percent: 0, error: `The installer stopped before it was done (${why}). Your app and data were not changed. Try again.` };
  };
  // --updated: close the running app without asking. --force-run: open the new one after.
  const child = spawnFile(file, ['--updated', '--force-run']);
  child.on('error', (e: Error) => failed(e.message));
  child.on('exit', (code: number | null) => { if (code !== 0) failed(`code ${code}`); });
  child.unref();
}
