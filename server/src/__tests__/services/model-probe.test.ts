// model-probe tests (#1438 PR 1): candidate selection (stalest-first, fresh
// real-traffic skip), label recording, per-pass budget, restart stagger +
// first-sighting scheduling, failed-probe backoff, transport-error
// inconclusiveness (verdict preserved), and the kill switch.

import { describe, it, expect, beforeAll, beforeEach, vi } from 'vitest';
import { initDb, getDb, getSetting, setSetting } from '../../db/index.js';
import {
  selectProbeCandidates,
  probeModel,
  recordProbeResult,
  runModelProbePass,
  resetModelProbeState,
  startModelProbe,
  runDailyProbe,
  stopModelProbe,
  MODEL_PROBE_STALE_MS,
} from '../../services/model-probe.js';
import type { ProbeCandidate } from '../../services/model-probe.js';

beforeAll(() => {
  process.env.ENCRYPTION_KEY = '0'.repeat(64);
  initDb(':memory:');
});

beforeEach(() => {
  resetModelProbeState();
  const db = getDb();
  db.prepare('DELETE FROM model_probe_status').run();
  db.prepare('DELETE FROM fallback_config').run();
  db.prepare('DELETE FROM profile_models').run();
  db.prepare('DELETE FROM api_keys').run();
  db.prepare('DELETE FROM models').run();
  // Fresh healthy key the models can hang off.
  db.prepare(`INSERT INTO api_keys (id, platform, label, encrypted_key, iv, auth_tag, status, enabled)
              VALUES (1, 'probe-test', '', '', '', '', 'healthy', 1)`).run();
});

function addModel(id: number, modelId: string, opts: { enabled?: number } = {}): void {
  getDb().prepare(`INSERT INTO models (id, platform, model_id, display_name, intelligence_rank, speed_rank, endpoint_scope, enabled)
                   VALUES (?, 'probe-test', ?, ?, 0, 0, '', ?)`).run(id, modelId, modelId, opts.enabled ?? 1);
}

const candidate = (over: Partial<ProbeCandidate> = {}): ProbeCandidate => ({
  keyId: 1,
  platform: 'probe-test',
  modelId: 'm1',
  modelDbId: 1,
  endpointScope: '',
  ...over,
});

// Seed one pass' worth of candidates so stagger/backoff choreography is
// deterministic: first sighting schedules (no probe), next pass probes.
function seedCandidates(n: number): ProbeCandidate[] {
  const out: ProbeCandidate[] = [];
  for (let i = 1; i <= n; i++) {
    addModel(i, `m${i}`);
    out.push(candidate({ modelId: `m${i}`, modelDbId: i }));
  }
  return out;
}

const selectFrom = (list: ProbeCandidate[]) => (limit: number) => list.slice(0, limit);
const chatOk = () => vi.fn(async () => ({}));
const chatFail = (message: string) => vi.fn(async () => { throw new Error(message); });
const noJitter = () => 0;

describe('candidate selection', () => {
  it('probes the stalest evidence first, never-probed before stale', () => {
    const db = getDb();
    addModel(1, 'old');
    addModel(2, 'fresh');
    addModel(3, 'never');
    recordProbeResult(db, candidate({ modelId: 'old', modelDbId: 1 }),
      { status: 'working', latencyMs: 5 }, new Date(Date.now() - MODEL_PROBE_STALE_MS - 1000));
    recordProbeResult(db, candidate({ modelId: 'fresh', modelDbId: 2 }),
      { status: 'working', latencyMs: 5 }, new Date());

    const picked = selectProbeCandidates(db, 10);
    expect(picked.map(p => p.modelId)).toEqual(['never', 'old']);
  });

  it('skips models with fresh evidence (staleness window)', () => {
    const db = getDb();
    addModel(1, 'fresh');
    recordProbeResult(db, candidate({ modelId: 'fresh', modelDbId: 1 }),
      { status: 'working', latencyMs: 5 }, new Date());
    expect(selectProbeCandidates(db, 10)).toEqual([]);
  });

  it('ignores disabled models and disabled/invalid keys', () => {
    const db = getDb();
    addModel(1, 'off-model', { enabled: 0 });
    addModel(2, 'bad-key-model');
    db.prepare("UPDATE api_keys SET status = 'invalid' WHERE id = 1").run();
    expect(selectProbeCandidates(db, 10)).toEqual([]);
  });
});

describe('probe outcome classification', () => {
  it('a successful chat is working with latency', async () => {
    const outcome = await probeModel(candidate(), { chat: chatOk() });
    expect(outcome.status).toBe('working');
    expect(outcome.latencyMs).toBeGreaterThanOrEqual(0);
  });

  it('a provider rejection is unavailable and carries the sanitized error', async () => {
    const outcome = await probeModel(candidate(), { chat: chatFail('403: quota exhausted upstream') });
    expect(outcome.status).toBe('unavailable');
    expect(outcome.error).toContain('403');
  });

  it('a transport error is inconclusive (error), never unavailable', async () => {
    const outcome = await probeModel(candidate(), { chat: chatFail('fetch failed: getaddrinfo ENOTFOUND api.example.com') });
    expect(outcome.status).toBe('error');
  });
});

describe('recording', () => {
  it('writes working with latency and clears prior errors', () => {
    const db = getDb();
    recordProbeResult(db, candidate(), { status: 'unavailable', error: '403' });
    recordProbeResult(db, candidate(), { status: 'working', latencyMs: 42 });
    const row = db.prepare('SELECT * FROM model_probe_status').get() as any;
    expect(row.status).toBe('working');
    expect(row.latency_ms).toBe(42);
    expect(row.last_error).toBeNull();
  });

  it('an inconclusive probe preserves the previous verdict', () => {
    const db = getDb();
    recordProbeResult(db, candidate(), { status: 'working', latencyMs: 10 });
    recordProbeResult(db, candidate(), { status: 'error', error: 'fetch failed' });
    const row = db.prepare('SELECT * FROM model_probe_status').get() as any;
    expect(row.status).toBe('working');
    expect(row.last_error).toBe('fetch failed');
  });
});

describe('probe pass', () => {
  it('first sighting schedules instead of probing; the next pass probes within budget', async () => {
    const list = seedCandidates(5);
    const chat = chatOk();
    const pass1 = await runModelProbePass({ chat, jitter: noJitter, maxProbes: 3, select: selectFrom(list) });
    expect(pass1.probed).toEqual([]);
    expect(chat).not.toHaveBeenCalled();

    const pass2 = await runModelProbePass({ chat, jitter: noJitter, maxProbes: 3, select: selectFrom(list) });
    expect(pass2.probed).toHaveLength(3);
    expect(chat).toHaveBeenCalledTimes(3);
  });

  it('a working probe clears pacing so the model is not re-probed until stale', async () => {
    const list = seedCandidates(1);
    const chat = chatOk;
    await runModelProbePass({ chat, jitter: noJitter, select: selectFrom(list) });
    await runModelProbePass({ chat, jitter: noJitter, select: selectFrom(list) });
    // Third pass: the single candidate just worked; nothing is probeable.
    const pass3 = await runModelProbePass({ chat, jitter: noJitter, select: selectFrom(list) });
    expect(pass3.probed).toEqual([]);
  });

  it('an unavailable probe backs off instead of re-probing every pass', async () => {
    const list = seedCandidates(1);
    const chat = chatFail('403 quota');
    // Pass 1: first sighting only schedules.
    await runModelProbePass({ chat, jitter: noJitter, select: selectFrom(list) });
    // Pass 2: the actual probe — fails, sets a 30m backoff.
    const pass2 = await runModelProbePass({ chat, jitter: noJitter, select: selectFrom(list) });
    expect(pass2.probed).toHaveLength(1);
    // Pass 3 immediately after: still inside the backoff, nothing probed.
    const pass3 = await runModelProbePass({ chat, jitter: noJitter, select: selectFrom(list) });
    expect(pass3.probed).toEqual([]);
    // Past the first backoff step (30m) it probes again.
    const later = Date.now() + 31 * 60_000;
    const pass4 = await runModelProbePass({ chat, jitter: noJitter, select: selectFrom(list), now: later });
    expect(pass4.probed).toHaveLength(1);
  });

  it('records outcomes in the table', async () => {
    const list = seedCandidates(2);
    await runModelProbePass({ chat: chatOk(), jitter: noJitter, select: selectFrom(list) });
    await runModelProbePass({ chat: chatOk(), jitter: noJitter, select: selectFrom(list) });
    const rows = getDb().prepare('SELECT model_id, status FROM model_probe_status ORDER BY model_id').all() as any[];
    expect(rows).toEqual([
      { model_id: 'm1', status: 'working' },
      { model_id: 'm2', status: 'working' },
    ]);
  });
});

describe('kill switch and lifecycle', () => {
  it('only the daily test is scheduled without MODEL_PROBE_ENABLED=1', () => {
    delete process.env.MODEL_PROBE_ENABLED;
    const scheduler = { every: vi.fn(() => () => undefined) };
    startModelProbe(scheduler as any);
    expect(scheduler.every.mock.calls.map((c: any[]) => c[2].name)).toEqual(['model-probe-daily']);
    stopModelProbe();
  });

  it('MODEL_PROBE_ENABLED=1 schedules the job on the 30m cadence', () => {
    process.env.MODEL_PROBE_ENABLED = '1';
    const scheduler = { every: vi.fn(() => () => undefined) };
    startModelProbe(scheduler as any);
    expect(scheduler.every).toHaveBeenCalledTimes(2);
    expect(scheduler.every.mock.calls[1][0]).toBe(30 * 60 * 1000);
    delete process.env.MODEL_PROBE_ENABLED;
    stopModelProbe();
  });
});

describe('the daily test at start', () => {
  const T = Date.parse('2026-12-30T08:00:00Z');
  const label = (id: string) => (getDb().prepare('SELECT status FROM model_probe_status WHERE model_id = ?').get(id) as { status: string } | undefined)?.status;
  beforeEach(() => { setSetting('model_probe_daily_at', '0'); setSetting('model_probe_daily', 'on'); setSetting('hub_route_pref', 'local-first'); });
  const chat = vi.fn(async (c: ProbeCandidate) => {
    if (c.modelId === 'gone') throw new Error('API error 404: Not Found');
    if (c.modelId === 'busy') throw Object.assign(new Error('API error 429: Too Many Requests'), { status: 429 });
    if (c.modelId === 'silent') throw new Error('request timed out');
    return {};
  });

  it('tests everything that is on, once a day: gone and silent are marked, busy is not', async () => {
    addModel(1, 'good'); addModel(2, 'gone'); addModel(3, 'busy'); addModel(4, 'silent'); addModel(5, 'mine-off', { enabled: 0 });
    expect((await runDailyProbe({ chat, now: T }))!.probed).toHaveLength(4);
    expect(['good', 'gone', 'busy', 'silent', 'mine-off'].map(label)).toEqual(['working', 'unavailable', 'unknown', 'unavailable', undefined]);
    expect(await runDailyProbe({ chat, now: T + 3600_000 })).toBeNull();
    expect(await runDailyProbe({ chat, now: T + 24 * 3600_000 })).not.toBeNull();
  });

  it('does nothing when switched off, under Local only, or for models of volunteers and this PC', async () => {
    addModel(1, 'good');
    setSetting('model_probe_daily', 'off'); expect(await runDailyProbe({ chat, now: T })).toBeNull();
    setSetting('model_probe_daily', 'on'); setSetting('hub_route_pref', 'local-only'); expect(await runDailyProbe({ chat, now: T })).toBeNull();
    setSetting('hub_route_pref', 'local-first');
    for (const p of ['aihorde', 'custom']) { getDb().prepare('UPDATE models SET platform = ?').run(p); getDb().prepare('UPDATE api_keys SET platform = ?').run(p); expect(await runDailyProbe({ chat, now: T })).toBeNull(); }
  });

  it('without internet marks nothing and tries again in an hour', async () => {
    addModel(1, 'good');
    await runDailyProbe({ chat: async () => { throw new Error('fetch failed'); }, now: T });
    expect(label('good')).toBe('unknown');
    expect(Number(getSetting('model_probe_daily_at'))).toBeLessThan(T);
    expect(await runDailyProbe({ chat, now: T + 61 * 60_000 })).not.toBeNull();
  });
});

describe('why a model did not answer', () => {
  const fail = (status: number, message: string) => ({ chat: async () => { throw Object.assign(new Error(message), { status }); } });
  const row = () => getDb().prepare('SELECT status, last_error FROM model_probe_status').get() as { status: string; last_error: string | null };

  it('calls a full server busy, not unavailable', async () => {
    for (const s of [429, 502, 503, 504, 529]) expect((await probeModel(candidate(), fail(s, 'try later'))).status, String(s)).toBe('error');
    expect((await probeModel(candidate(), fail(403, 'Forbidden'))).status).toBe('unavailable');
  });

  it('keeps the reason, also when the first test had no verdict', () => {
    recordProbeResult(getDb(), candidate(), { status: 'error', error: '503 overloaded' });
    expect(row()).toEqual({ status: 'unknown', last_error: '503 overloaded' });
    recordProbeResult(getDb(), candidate(), { status: 'unavailable', error: '403 Forbidden' });
    expect(row()).toEqual({ status: 'unavailable', last_error: '403 Forbidden' });
  });

  it('switches off a model that is gone for good, and only that one', async () => {
    addModel(1, 'm1'); addModel(2, 'm2');
    for (const id of [1, 2]) getDb().prepare('INSERT INTO fallback_config (model_db_id, priority, enabled) VALUES (?, ?, 1)').run(id, id);
    expect((await probeModel(candidate(), fail(410, 'This model has reached its end of life'))).retired).toBe(true);
    expect((await probeModel(candidate({ modelId: 'm2', modelDbId: 2 }), fail(403, 'Forbidden'))).retired).toBeUndefined();
    expect(getDb().prepare('SELECT model_db_id AS id, enabled FROM fallback_config ORDER BY id').all()).toEqual([{ id: 1, enabled: 0 }, { id: 2, enabled: 1 }]);
    expect(selectProbeCandidates(getDb(), 5, Date.now(), { force: true }).map(c => c.modelId)).toEqual(['m2']);
  });
});
