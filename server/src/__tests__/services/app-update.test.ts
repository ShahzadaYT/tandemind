import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { checkForUpdate, installUpdate, launchInstaller, updateProgress } from '../../services/app-update.js';
import { resetAppVersionCache } from '../../lib/app-version.js';

const HOST = 'https://github.com/ShahzadaYT/tandemind/releases/download/t/Setup.exe';
const sha = (s: string) => `sha256:${createHash('sha256').update(s).digest('hex')}`;
const github = (tag: string, served = 'installer', digest: string | undefined = sha(served), url = HOST) => vi.fn(async (u: string) => (String(u).includes('api.github.com')
  ? Response.json({ tag_name: tag, assets: [{ name: 'Setup.exe', browser_download_url: url, digest, size: served.length }] })
  : new Response(served))) as unknown as typeof fetch;

const launched: string[] = [];
const launch = (f: string) => { launched.push(f); };
const backup = vi.fn();
beforeEach(() => { process.env.FREEAPI_VERSION = '1.5.0'; resetAppVersionCache(); launched.length = 0; backup.mockReset(); });
afterEach(() => {
  delete process.env.FREEAPI_VERSION; resetAppVersionCache();
  for (const f of launched) fs.rmSync(path.dirname(f), { recursive: true, force: true });
});

it('compares the release with the version of the app that is running', async () => {
  for (const [tag, newer] of [['v1.5.0', false], ['v1.4.9', false], ['v1.3.1', false], ['v0.99.99', false], ['v1.5.1', true], ['v1.5.10', true], ['v1.10.0', true], ['v2.0.0', true]] as const) {
    expect(await checkForUpdate(github(tag)), tag).toMatchObject({ current: '1.5.0', latest: tag.slice(1), newer });
  }
  await expect(checkForUpdate(github('nightly'))).rejects.toThrow(/not a version number/);
});

it('downloads, saves the data, then starts the installer, in that order', async () => {
  await installUpdate({ get: github('v1.5.1'), backup: () => { expect(launched).toHaveLength(0); backup(); }, launch });
  expect(backup).toHaveBeenCalledOnce();
  expect(fs.readFileSync(launched[0]!, 'utf8')).toBe('installer');
  expect(updateProgress()).toEqual({ phase: 'installing', percent: 100 });
});

it('starts nothing when there is nothing newer or the data cannot be saved', async () => {
  await expect(installUpdate({ get: github('v1.5.0'), backup, launch })).rejects.toThrow(/newest/);
  await expect(installUpdate({ get: github('v1.5.1'), backup: () => { throw new Error('disk full'); }, launch })).rejects.toThrow(/nothing was installed: disk full/);
  expect(launched).toHaveLength(0);
  expect(updateProgress()).toMatchObject({ phase: 'failed', error: expect.stringMatching(/disk full/) });
});

it('will not open an installer with a wrong or missing checksum, or from elsewhere', async () => {
  await expect(installUpdate({ get: github('v1.5.1', 'tampered', sha('the real one')), backup, launch })).rejects.toThrow(/checksum/);
  await expect(installUpdate({ get: github('v1.5.1', 'x', ''), backup, launch })).rejects.toThrow(/no checksum/);
  await expect(installUpdate({ get: github('v1.5.1', 'x', sha('x'), 'https://evil.example/Setup.exe'), backup, launch })).rejects.toThrow(/not hosted/);
  expect(launched).toHaveLength(0);
  expect(backup).not.toHaveBeenCalled();
});

it('downloads once when two windows press the button', async () => {
  const get = github('v1.5.1');
  await Promise.all([installUpdate({ get, backup, launch }), installUpdate({ get, backup, launch })]);
  expect(launched).toHaveLength(1);
  expect(get).toHaveBeenCalledTimes(2); // the release, the file
});

it('says why GitHub gave no answer', async () => {
  await expect(checkForUpdate((async () => { throw new TypeError('fetch failed'); }) as typeof fetch)).rejects.toThrow(/internet connection/);
  await expect(checkForUpdate((async () => new Response('', { status: 403 })) as typeof fetch)).rejects.toThrow(/limiting/);
});

it('tries a crashed installer once more, then says so', () => {
  const exits: ((code: number) => void)[] = [];
  const spawnFile = vi.fn(() => ({ on: (e: string, fn: (a: never) => void) => { if (e === 'exit') exits.push(fn as never); }, unref: () => {} }));
  launchInstaller('Setup.exe', spawnFile as never);
  expect(spawnFile).toHaveBeenCalledWith('Setup.exe', ['--updated', '--force-run']);
  exits[0]!(3221225477);
  expect(spawnFile).toHaveBeenCalledTimes(2);
  exits[1]!(3221225477);
  expect(spawnFile).toHaveBeenCalledTimes(2);
  expect(updateProgress()).toMatchObject({ phase: 'failed', error: expect.stringMatching(/Try again/) });
});
