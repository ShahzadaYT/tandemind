import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Server } from 'node:http';
import { createApp } from '../../app.js';
import { getUnifiedApiKey, initDb } from '../../db/index.js';
import { storeRoutePref } from '../../services/route-pref.js';
import * as whisper from '../../services/local-whisper.js';
import * as media from '../../services/media.js';

vi.mock('../../middleware/requireAuth.js', async original => ({
  ...await original<object>(), requireAuth: (_req: unknown, _res: unknown, next: () => void) => next(),
}));
vi.mock('../../services/local-whisper.js', async original => ({
  ...await original<object>(), whisperInstalled: vi.fn(() => true), installWhisper: vi.fn(), transcribeLocally: vi.fn(),
}));
vi.mock('../../services/media.js', async original => ({ ...await original<object>(), runTranscription: vi.fn(), runSpeech: vi.fn() }));

const local = vi.mocked(whisper.transcribeLocally);
const cloud = vi.mocked(media.runTranscription);
const speak = vi.mocked(media.runSpeech);
let server: Server; let base: string;
async function call(path: string, init?: RequestInit) {
  const res = await fetch(base + path, init);
  const text = await res.text();
  let body: any = null;
  try { body = JSON.parse(text); } catch { /* not JSON */ }
  return { status: res.status, text, body, headers: res.headers };
}
const post = (path: string, body?: object) => call(path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: body && JSON.stringify(body) });
const send = (fields: Record<string, string> = {}) => {
  const form = new FormData();
  form.append('file', new Blob(['sound'], { type: 'audio/webm' }), 'a.webm');
  for (const [k, v] of Object.entries({ model: 'auto', ...fields })) form.append(k, v);
  return call('/v1/audio/transcriptions', { method: 'POST', headers: { Authorization: `Bearer ${getUnifiedApiKey()}` }, body: form });
};

beforeEach(async () => {
  process.env.DEV_MODE = 'true';
  initDb(':memory:');
  vi.clearAllMocks();
  vi.mocked(whisper.whisperInstalled).mockReturnValue(true);
  local.mockResolvedValue({ text: 'hello there', segments: [{ start: 0, end: 1.5, text: 'hello there' }] });
  cloud.mockResolvedValue({ platform: 'groq', modelId: 'whisper-large-v3', text: 'from the cloud' } as never);
  server = createApp().listen(0, '127.0.0.1');
  await new Promise(r => server.once('listening', r));
  base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
});
afterEach(() => { server.close(); });

describe('speech to text', () => {
  it('uses this PC first, in every format', async () => {
    const json = await send();
    expect(json.body).toEqual({ text: 'hello there' });
    expect(json.headers.get('x-provider')).toBe('local');
    expect((await send({ response_format: 'text' })).text).toBe('hello there');
    const long = await send({ response_format: 'verbose_json', language: 'de' });
    expect(long.body).toMatchObject({ text: 'hello there', segments: [{ start: 0, end: 1.5, text: 'hello there' }] });
    expect(local.mock.calls.at(-1)![1]).toMatchObject({ language: 'de' });
    expect((await send({ response_format: 'vtt' })).text).toBe('WEBVTT\n\n00:00:00.000 --> 00:00:01.500\nhello there\n');
    expect(cloud).not.toHaveBeenCalled();
  });

  it('whisper-1 also stays here; a cloud model asked for by name goes to the cloud', async () => {
    expect((await send({ model: 'whisper-1' })).body.text).toBe('hello there');
    expect((await send({ model: 'whisper-large-v3' })).body.text).toBe('from the cloud');
  });

  it('falls back to the cloud when this PC cannot, but never in local only', async () => {
    local.mockRejectedValue(new Error('broken clip'));
    expect((await send()).body.text).toBe('from the cloud');
    cloud.mockClear();
    storeRoutePref('local-only');
    const failed = await send();
    expect(failed.status).toBe(502);
    expect(failed.body.error.message).toContain('broken clip');
    vi.mocked(whisper.whisperInstalled).mockReturnValue(false);
    const missing = await send();
    expect(missing.status).toBe(503);
    expect(missing.body.error.code).toBe('local_speech_missing');
    expect((await send({ model: 'whisper-large-v3' })).status).toBe(400);
    expect(cloud).not.toHaveBeenCalled();
  });

  it('goes to the cloud when speech is not installed here', async () => {
    vi.mocked(whisper.whisperInstalled).mockReturnValue(false);
    expect((await send()).body.text).toBe('from the cloud');
    expect(local).not.toHaveBeenCalled();
  });
});

describe('voice routes', () => {
  it('says what is available', async () => {
    const r = await call('/api/voice/status');
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ localWhisper: { model: expect.any(String), downloading: null }, cloudSttAvailable: expect.any(Boolean), ttsAvailable: expect.any(Boolean) });
  });

  it('starts the install and answers at once', async () => {
    const r = await post('/api/voice/install-whisper');
    expect(r.status).toBe(202);
    expect(whisper.installWhisper).toHaveBeenCalledOnce();
  });

  it('reads text aloud through a cloud voice, and refuses in local only', async () => {
    speak.mockResolvedValue({ platform: 'freetts', modelId: 'x', audio: Buffer.from('mp3!'), contentType: 'audio/mpeg' } as never);
    const r = await post('/api/voice/tts', { text: 'Good morning' });
    expect(r.status).toBe(200);
    expect(r.headers.get('content-type')).toContain('audio/mpeg');
    expect(r.text).toBe('mp3!');
    expect((await post('/api/voice/tts', { text: ' ' })).status).toBe(400);
    expect((await post('/api/voice/tts', { text: 'x'.repeat(5001) })).status).toBe(400);
    speak.mockClear();
    storeRoutePref('local-only');
    expect((await post('/api/voice/tts', { text: 'Good morning' })).status).toBe(403);
    expect(speak).not.toHaveBeenCalled();
  });
});
