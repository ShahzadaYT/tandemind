import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { Server } from 'node:http';
import { createApp } from '../../app.js';
import { getDb, getUnifiedApiKey, initDb, setSetting } from '../../db/index.js';
import { setAgentChatForTests } from '../../routes/agent.js';
import { answerApproval, getRun, stopRun } from '../../services/agent.js';
import { handleHubMode } from '../../services/hub-modes.js';

// Jobs that Claude Code, Codex and others hand to Tandemind: they follow the choice under the model button.
describe('delegate_task', () => {
  let server: Server; let port: number; let work: string;
  const ids: string[] = [];
  const tool = async (name: string, args: object) => {
    const res = await fetch(`http://127.0.0.1:${port}/mcp`, { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${getUnifiedApiKey()}` }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }) });
    const { result } = await res.json() as any;
    return { failed: !!result.isError, text: result.content[0].text as string };
  };
  const delegate = async (args: object = {}) => {
    const r = await tool('delegate_task', { task: 'Look around', folder: work, ...args });
    if (!r.failed) ids.push(JSON.parse(r.text).run_id);
    return r;
  };
  const ended = async (id: string) => { for (let i = 0; i < 150 && getRun(id)!.status === 'running'; i++) await new Promise(r => setTimeout(r, 20)); };

  beforeAll(async () => {
    process.env.ENCRYPTION_KEY = '0'.repeat(64);
    initDb(':memory:');
    setSetting('enable_mcp', '1');
    work = fs.mkdtempSync(path.join(os.tmpdir(), 'delegate-'));
    server = createApp().listen(0, '127.0.0.1');
    await new Promise<void>(r => (server.listening ? r() : server.once('listening', () => r())));
    port = (server.address() as { port: number }).port;
  });
  afterEach(async () => {
    for (const id of ids.splice(0)) { stopRun(id); await ended(id); }
    setAgentChatForTests(null);
    setSetting('hub_route_pref', 'local-first'); setSetting('hub_default_mode', '');
  });
  afterAll(() => { server.close(); fs.rmSync(work, { recursive: true, force: true }); });

  it('remembers what a big cloud model can hold, and less for a model it knows nothing about', async () => {
    for (let i = 0; i < 12; i++) fs.writeFileSync(path.join(work, `f${i}.txt`), `FILE${i} ` + 'words here '.repeat(1300));
    const big = getDb().prepare('SELECT model_id AS id FROM models WHERE context_window >= 200000 LIMIT 1').get() as { id: string };
    const seen = async (model: string) => {
      let n = 0; let last = 0;
      setAgentChatForTests(async m => {
        last = Math.max(last, m.reduce((t, x) => t + String(x.content ?? '').length, 0));
        return n < 12 ? { content: null, toolCalls: [{ name: 'read_file', args: { path: `f${n++}.txt` } }] } : { content: 'Done.', toolCalls: [] };
      });
      const r = await delegate({ model });
      const id = JSON.parse(r.text).run_id;
      for (let i = 0; i < 150 && !['done', 'error'].includes(getRun(id)!.status); i++) {
        const ask = getRun(id)!.steps.find(s => s.status === 'pending'); if (ask) answerApproval(id, ask.id, true);
        await new Promise(z => setTimeout(z, 20));
      }
      expect(getRun(id)!.steps.filter(x => x.kind === 'error').map(x => x.text)).toEqual([]);
      return last;
    };
    expect(await seen(big.id)).toBeGreaterThan(75_000);
    expect(await seen('nobody/knows-this')).toBeLessThan(65_000);
  });

  it('stays in the cloud on Cloud only, and leaves the other choices alone', async () => {
    setAgentChatForTests(async () => ({ content: 'Done.', toolCalls: [], model: 'cloud-one' }));
    setSetting('hub_route_pref', 'cloud-first');
    await delegate();
    expect(getRun(ids[0])!.mode).toBe('cloud');
    await ended(ids[0]);
    expect(JSON.parse((await tool('agent_run_status', { run_id: ids[0] })).text)).toMatchObject({ status: 'done', model: 'cloud-one', error: null });
    await delegate({ mode: 'private' });
    expect(getRun(ids[1])!.mode).toBe('private');
    await ended(ids[1]);
    setSetting('hub_default_mode', 'cloud-review');
    await delegate();
    expect(getRun(ids[2])!.mode).toBeUndefined();
    await ended(ids[2]);
    setSetting('hub_route_pref', 'local-first'); setSetting('hub_default_mode', '');
    await delegate();
    expect(getRun(ids[3])!.mode).toBeUndefined();
  });

  it('refuses a cloud job at once on Local only, with the reason', async () => {
    setSetting('hub_route_pref', 'local-only');
    for (const args of [{ mode: 'cloud' }, { model: '@cf/qwen/some-model' }]) {
      const r = await delegate(args);
      expect(r.failed).toBe(true);
      expect(r.text).toContain('Local only is on');
    }
    expect(ids).toHaveLength(0);
  });

  it('says why a job failed', async () => {
    setAgentChatForTests(async () => { throw new Error('the provider said no'); });
    await delegate();
    await ended(ids[0]);
    const s = JSON.parse((await tool('agent_run_status', { run_id: ids[0] })).text);
    expect(s.status).toBe('error');
    expect(s.error).toContain('the provider said no');
  });

  it('cloud mode asks the model that was named first, before the review model and the best-ranked one', async () => {
    const db = getDb();
    const [best, second, named] = db.prepare(`SELECT m.model_id AS id, m.platform FROM fallback_config f JOIN models m ON m.id = f.model_db_id
      WHERE m.platform NOT IN ('custom', 'aihorde') AND f.enabled = 1 AND m.enabled = 1 AND m.supports_tools = 1 GROUP BY m.model_id ORDER BY m.intelligence_rank LIMIT 3`).all() as { id: string; platform: string }[];
    for (const p of new Set([best, second, named].map(m => m.platform))) db.prepare(`INSERT INTO api_keys (platform, label, encrypted_key, iv, auth_tag, status, enabled) VALUES (?, 'k', 'e', 'i', 't', 'healthy', 1)`).run(p);
    setSetting('hub_review_model', second.id);
    const asked: string[] = [];
    const real = globalThis.fetch;
    vi.stubGlobal('fetch', async (_u: string, init: RequestInit) => { asked.push(JSON.parse(init.body as string).model); return new Response(JSON.stringify({ choices: [{ message: { role: 'assistant', content: 'hi' }, finish_reason: 'stop' }] }), { headers: { 'x-routed-via': 'x/y' } }); });
    const ask = async (model?: string) => {
      const res: any = { headersSent: false, setHeader() {}, status() { return res; }, json() { return res; }, once() {} };
      await handleHubMode({ headers: { 'x-hub-mode': 'cloud' }, socket: { localPort: 1 }, body: { model, messages: [{ role: 'user', content: 'q' }] } } as any, res, {} as any);
    };
    try { await ask(named.id); await ask(); } finally { vi.stubGlobal('fetch', real); setSetting('hub_review_model', ''); }
    expect(asked).toEqual([named.id, second.id]);
  });
});
