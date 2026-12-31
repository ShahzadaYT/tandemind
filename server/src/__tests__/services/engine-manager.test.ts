import { describe, it, expect, beforeAll, beforeEach, afterAll, afterEach, vi } from 'vitest';
import { spawn } from 'node:child_process';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

vi.hoisted(() => { process.env.LOCALHUB_ENGINE_PORT = '31496'; });

import { createApp } from '../../app.js';
import { getDb, getSetting, getUnifiedApiKey, initDb, setSetting } from '../../db/index.js';
import { cardLent, checkIdle, engineState, fitCard, lendCard, loadModel, lookAtCard, setCardReaderForTests, setExtraFolders, setIdleMinutes, useCardAnyway, unloadModel, useLocalModel } from '../../services/engine.js';

function gguf(): Buffer {
  const u32 = (n: number) => { const b = Buffer.alloc(4); b.writeUInt32LE(n); return b; };
  const u64 = (n: number) => { const b = Buffer.alloc(8); b.writeBigUInt64LE(BigInt(n)); return b; };
  const str = (s: string) => Buffer.concat([u64(s.length), Buffer.from(s)]);
  const kv = [
    Buffer.concat([str('general.architecture'), u32(8), str('llama')]),
    Buffer.concat([str('llama.context_length'), u32(4), u32(32768)]),
    Buffer.concat([str('llama.block_count'), u32(4), u32(40)]),
  ];
  return Buffer.concat([Buffer.from('GGUF'), u32(3), u64(0), u64(kv.length), ...kv]);
}

const fake = path.join(path.dirname(fileURLToPath(import.meta.url)), '../fixtures/fake-llama-server.mjs');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hub-manager-'));
const file = (name: string) => path.join(dir, `${name}.gguf`);
const log = path.join(dir, 'engine.log');
const spawns = path.join(dir, 'spawns.txt');
const spawned = () => (fs.existsSync(spawns) ? fs.readFileSync(spawns, 'utf8').trim().split('\n').filter(Boolean) : []);
const until = async (ok: () => boolean) => { for (let i = 0; i < 100 && !ok(); i++) await new Promise(r => setTimeout(r, 100)); };
/** A response that stays open until .emit('close'). */
const openResponse = () => new EventEmitter() as EventEmitter & { once: EventEmitter['once'] };
const ready = async (name: string) => { await loadModel(getDb(), { path: file(name) }, log); await until(() => engineState().status !== 'loading'); };

beforeAll(() => {
  process.env.LOCALHUB_ENGINE = fake;
  process.env.LOCALHUB_VRAM_FREE_MIB = '24000';
  process.env.FAKE_SPAWN_LOG = spawns;
  process.env.ENCRYPTION_KEY = '0'.repeat(64);
  for (const n of ['Alpha-Chat', 'Beta-Chat', 'Mute-Chat']) fs.writeFileSync(file(n), gguf());
  initDb(':memory:');
  setSetting('ollama_emulation', 'key-required');
  setExtraFolders([dir]);
});
afterEach(async () => { await unloadModel(getDb()); fs.rmSync(spawns, { force: true }); });
afterAll(() => { fs.rmSync(dir, { recursive: true, force: true }); });

describe('a render borrows the card', () => {
  const request = (body: object, headers: Record<string, string> = {}) => Object.assign(openResponse(), { req: { headers, body } });
  const say = (content: string) => ({ messages: [{ role: 'user', content }] });
  afterEach(async () => { await lendCard(getDb(), 0); setSetting('hub_route_pref', 'local-first'); });

  it('private words wait and get the model back, ordinary words go on to the cloud', async () => {
    await ready('Alpha-Chat');
    await lendCard(getDb(), 60);
    expect(engineState().status).toBe('idle');
    const plain = request(say('What is a good name for a bakery?'));
    expect(await useLocalModel(getDb(), plain, undefined)).toBeUndefined();
    expect((plain as any).hubNote).toBe('pc-busy');
    expect(engineState().status).toBe('idle');
    let done = false;
    const secret = request(say('Keep this private: my diary'));
    const waiting = useLocalModel(getDb(), secret, undefined).then(() => { done = true; });
    await new Promise(r => setTimeout(r, 600));
    expect(done).toBe(false);
    await lendCard(getDb(), 0);
    await waiting;
    expect(engineState().status).toBe('ready');
    expect((secret as any).req.headers['x-hub-mode']).toBe('private');
    secret.emit('close');
  });

  it('Private waits for every message, and a loan that nobody extends runs out', async () => {
    await ready('Alpha-Chat');
    setSetting('hub_route_pref', 'local-only');
    await lendCard(getDb(), 1);
    expect(cardLent()).toBe(true);
    const res = request(say('Hello'));
    await useLocalModel(getDb(), res, undefined);
    res.emit('close');
    expect(engineState().status).toBe('ready');
  });

  it('a message forced to the cloud under Local only is refused at once, render or not', async () => {
    setSetting('hub_route_pref', 'local-only');
    await lendCard(getDb(), 60);
    const t0 = Date.now();
    await expect(useLocalModel(getDb(), request(say('Hello'), { 'x-hub-mode': 'cloud' }), undefined)).rejects.toThrow(/Local only is on/);
    expect(Date.now() - t0).toBeLessThan(500);
  });

  it('a cloud model picked by name does not wait for the card, a private message still does', async () => {
    setSetting('hub_route_pref', 'cloud-first');
    await lendCard(getDb(), 60);
    const t0 = Date.now();
    expect(await useLocalModel(getDb(), request(say('Hello')), '@cf/qwen/some-model')).toBe('@cf/qwen/some-model');
    expect(Date.now() - t0).toBeLessThan(500);
    setSetting('hub_route_pref', 'local-only');
    await expect(useLocalModel(getDb(), request(say('Hello')), '@cf/qwen/some-model')).rejects.toThrow(/Local only is on/);
    expect(Date.now() - t0).toBeLessThan(1000);
    await lendCard(getDb(), 0);
  });

  it('a chat set to the cloud neither starts nor waits for the model on this PC, also when the app is on Automatic', async () => {
    await ready('Alpha-Chat');
    setSetting('hub_route_pref', 'local-first');
    await lendCard(getDb(), 60);
    const t0 = Date.now();
    const lent = request(say('Hello'), { 'x-hub-mode': 'cloud' });
    await useLocalModel(getDb(), lent, 'auto');
    expect((lent as any).hubNote).toBeUndefined();
    await lendCard(getDb(), 0);
    await useLocalModel(getDb(), request(say('Hello'), { 'x-hub-mode': 'cloud' }), 'auto');
    expect(Date.now() - t0).toBeLessThan(1000);
    expect(engineState()).toMatchObject({ status: 'idle', busy: 0 });
  });

  it('a chat on Automatic starts the model on this PC, also when the app is on the cloud, and keeps private words here', async () => {
    await ready('Alpha-Chat');
    await lendCard(getDb(), 60); await lendCard(getDb(), 0);
    setSetting('hub_route_pref', 'cloud-first');
    const secret = request(say('Keep this private: my diary'), { 'x-hub-mode': 'smart' });
    await useLocalModel(getDb(), secret, 'auto'); secret.emit('close');
    expect((secret as any).req.headers['x-hub-mode']).toBe('private');
    await lendCard(getDb(), 60); await lendCard(getDb(), 0);
    expect(engineState().status).toBe('idle');
    const smart = request(say('Hello'), { 'x-hub-mode': 'smart' });
    await useLocalModel(getDb(), smart, 'auto'); smart.emit('close');
    expect((smart as any).req.headers['x-hub-mode']).toBe('escalate');
    expect(engineState().status).toBe('ready');
    setSetting('hub_route_pref', 'local-first');
    const plain = request(say('Hello'), { 'x-hub-mode': 'smart' });
    await useLocalModel(getDb(), plain, 'auto'); plain.emit('close');
    expect((plain as any).req.headers['x-hub-mode']).toBeUndefined();
  });

  it('lets a running answer finish first', async () => {
    await ready('Alpha-Chat');
    const res = request(say('Hello'));
    await useLocalModel(getDb(), res, undefined);
    const lending = lendCard(getDb(), 60);
    await new Promise(r => setTimeout(r, 300));
    expect(engineState().status).toBe('ready');
    res.emit('close');
    await lending;
    expect(engineState().status).toBe('idle');
  });

  describe('a program that never asks', () => {
    let load = 0;
    beforeEach(() => { load = 0; setCardReaderForTests(async () => ({ users: [{ pid: 4242, name: 'SomeGame', load }], othersMiB: 9000, freeMiB: 3000 })); });
    afterEach(() => setCardReaderForTests(null));
    const look = async (n = 3) => { for (let i = 0; i < n; i++) await lookAtCard(getDb()); };

    it('gets the card after the running answer, and the screen says who has it', async () => {
      await ready('Alpha-Chat');
      const res = request(say('Hello'));
      await useLocalModel(getDb(), res, undefined);
      load = 95;
      await look();
      expect(engineState()).toMatchObject({ status: 'ready', card: { by: 'SomeGame' } });
      res.emit('close');
      await until(() => engineState().status === 'idle');
      expect(engineState().status).toBe('idle');
      const plain = request(say('What is a good name for a bakery?'));
      await useLocalModel(getDb(), plain, undefined);
      expect((plain as any).hubNote).toBe('pc-busy');
    });

    it('a private message waits before the model is loaded on top of it, until the person says use it anyway', async () => {
      await unloadModel(getDb());
      setSetting('hub_last_model', 'alpha-chat');
      load = 95;
      let done = false;
      const secret = request(say('Keep this private: my diary'));
      const waiting = useLocalModel(getDb(), secret, 'local/alpha-chat').then(() => { done = true; });
      await until(() => !!engineState().card);
      await new Promise(r => setTimeout(r, 500));
      expect(done).toBe(false);
      expect(engineState()).toMatchObject({ status: 'idle', card: { by: 'SomeGame' } });
      expect(useCardAnyway()).toBe(true);
      await waiting;
      expect(engineState().status).toBe('ready');
      secret.emit('close');
    }, 15_000);
  });

  it('starts the load again when a render took the card in the middle of it', async () => {
    await unloadModel(getDb());
    const res = request(say('Keep this private: my diary'));
    const waiting = useLocalModel(getDb(), res, 'local/alpha-chat');
    while (engineState().status !== 'loading') await new Promise(r => setTimeout(r, 1));
    await lendCard(getDb(), 60);
    expect(engineState().status).toBe('idle');
    await new Promise(r => setTimeout(r, 400));
    await lendCard(getDb(), 0);
    await waiting;
    expect(engineState().status).toBe('ready');
    res.emit('close');
  });

  it('puts as many experts on the card as fit, keeps the cache, and never parks more than the person chose', () => {
    const moe = { id: 'm', name: 'm', path: 'none.gguf', sizeMiB: 15679, layers: 41, maxContext: 262144, moe: true } as any;
    const saved = { context: 32768, settings: { kv: 'q8_0' as const, moeCpuLayers: 41, moeCacheMiB: 2000 } };
    const roomy = fitCard(moe, saved, 14500);
    const tight = fitCard(moe, saved, 10000);
    expect(roomy).toMatchObject({ ceiling: saved.settings, settings: { kv: 'q8_0', moeCacheMiB: 2000 } });
    expect(roomy.settings!.moeCpuLayers).toBeLessThan(tight.settings!.moeCpuLayers!);
    expect(tight.settings!.moeCpuLayers).toBeLessThan(41);
    expect(fitCard(moe, saved, 5000)).toBe(saved);
    const plain = { context: 32768, settings: { kv: 'q8_0' as const } };
    expect(fitCard(moe, plain, 14500)).toBe(plain);
  });
});

describe('model manager', () => {
  it('starts the engine again when it dies after it was ready, but not forever', async () => {
    await ready('Alpha-Chat');
    const kill = () => process.kill(JSON.parse(getSetting('hub_engine_pid')!).pid, 'SIGKILL');
    kill();
    await until(() => spawned().length === 2 && engineState().status === 'ready');
    expect(engineState()).toMatchObject({ status: 'ready', model: { id: 'alpha-chat' } });
    expect(spawned()).toEqual(['alpha-chat', 'alpha-chat']);
    kill();
    await until(() => spawned().length === 3 && engineState().status === 'ready');
    kill(); // third death: out of restarts
    await until(() => engineState().status === 'error');
    expect(engineState().status).toBe('error');
    expect(spawned()).toHaveLength(3);
  });

  it('starts exactly one server for 20 requests at once', async () => {
    const responses = Array.from({ length: 20 }, openResponse);
    const names = await Promise.all(responses.map(r => useLocalModel(getDb(), r, 'local/alpha-chat')));
    expect(new Set(names)).toEqual(new Set(['alpha-chat']));
    expect(spawned()).toEqual(['alpha-chat']);
    expect(engineState().busy).toBe(20);
    responses.forEach(r => r.emit('close'));
    expect(engineState().busy).toBe(0);
  });

  it('keeps the current model when the next one does not fit', async () => {
    await ready('Alpha-Chat');
    process.env.LOCALHUB_VRAM_FREE_MIB = '600';
    try {
      await expect(loadModel(getDb(), { path: file('Beta-Chat'), context: 32768 }, log)).rejects.toMatchObject({ status: 409 });
    } finally {
      process.env.LOCALHUB_VRAM_FREE_MIB = '24000';
    }
    expect(engineState()).toMatchObject({ status: 'ready', model: { id: 'alpha-chat' } });
    expect(spawned()).toEqual(['alpha-chat']);
  });

  it('waits for a running reply before swapping, and never idle-unloads during one', async () => {
    const reply = openResponse();
    await useLocalModel(getDb(), reply, 'alpha-chat');
    setIdleMinutes(5);
    expect(await checkIdle(Date.now() + 3_600_000)).toBe(false);

    const next = openResponse();
    const swap = useLocalModel(getDb(), next, 'beta-chat');
    await new Promise(r => setTimeout(r, 500));
    expect(engineState().model?.id).toBe('alpha-chat');
    reply.emit('close');
    expect(await swap).toBe('beta-chat');
    expect(engineState()).toMatchObject({ status: 'ready', model: { id: 'beta-chat' } });
    next.emit('close');
  });

  it('runs on the CPU, and says so, when GPU memory cannot be read at all', async () => {
    process.env.LOCALHUB_NVIDIA_SMI = path.join(dir, 'no-such-program');
    process.env.LOCALHUB_VRAM_FREE_MIB = '0';
    try {
      await loadModel(getDb(), { path: file('Alpha-Chat') }, log);
      await until(() => engineState().status !== 'loading');
      expect(engineState()).toMatchObject({ status: 'ready', gpuLayers: 0 });
      expect(engineState().note).toContain('CPU');
    } finally {
      delete process.env.LOCALHUB_NVIDIA_SMI;
      process.env.LOCALHUB_VRAM_FREE_MIB = '24000';
    }
  });

  it('is not ready when the model cannot answer a test prompt', async () => {
    await ready('Mute-Chat');
    expect(engineState().status).toBe('error');
    expect(engineState().error).toContain('test prompt');
  });

  it('stops a server left over from a crash', async () => {
    const orphan = spawn(process.execPath, [fake, '-m', 'x.gguf', '--alias', 'orphan', '--port', '31496'], { stdio: 'ignore' });
    const gone = new Promise(r => orphan.once('exit', r));
    await new Promise(r => setTimeout(r, 800));
    setSetting('hub_engine_pid', JSON.stringify({ pid: orphan.pid, image: path.basename(process.execPath) }));
    await ready('Alpha-Chat');
    await gone;
    expect(engineState()).toMatchObject({ status: 'ready', model: { id: 'alpha-chat' } });
  });

  it('leaves a program it did not start alone', async () => {
    const other = http.createServer((_q, r) => r.end('{}'));
    await new Promise<void>(r => other.listen(31496, '127.0.0.1', r));
    try {
      await expect(loadModel(getDb(), { path: file('Alpha-Chat') }, log)).rejects.toMatchObject({ status: 409 });
      expect(other.listening).toBe(true);
    } finally {
      await new Promise(r => other.close(r));
    }
  });
});

describe('every API loads the model it names', () => {
  const calls: [string, string, unknown][] = [
    ['OpenAI chat', '/v1/chat/completions', { model: 'local/alpha-chat', messages: [{ role: 'user', content: 'hi' }] }],
    ['OpenAI completions', '/v1/completions', { model: 'local/alpha-chat', prompt: 'hi' }],
    ['Anthropic', '/v1/messages', { model: 'local/alpha-chat', max_tokens: 16, messages: [{ role: 'user', content: 'hi' }] }],
    ['Responses', '/v1/responses', { model: 'local/alpha-chat', input: 'hi' }],
    ['Gemini', '/v1beta/models/alpha-chat:generateContent', { contents: [{ role: 'user', parts: [{ text: 'hi' }] }] }],
    ['Ollama chat', '/api/chat', { model: 'alpha-chat:latest', stream: false, messages: [{ role: 'user', content: 'hi' }] }],
    ['Ollama generate', '/api/generate', { model: 'alpha-chat', stream: false, prompt: 'hi' }],
  ];

  it.each(calls)('%s', async (_name, url, body) => {
    const server = createApp().listen(0, '127.0.0.1');
    await new Promise(r => server.once('listening', r));
    try {
      const port = (server.address() as { port: number }).port;
      const res = await fetch(`http://127.0.0.1:${port}${url}`, {
        method: 'POST',
        headers: { authorization: `Bearer ${getUnifiedApiKey()}`, 'content-type': 'application/json' },
        body: JSON.stringify(body),
      });
      const text = await res.text();
      expect(res.status, text).toBe(200);
      expect(text).toContain('hello from the engine');
      expect(spawned()).toEqual(['alpha-chat']);
      await until(() => engineState().busy === 0);
      expect(engineState().busy).toBe(0);
    } finally {
      server.close();
    }
  });
});
