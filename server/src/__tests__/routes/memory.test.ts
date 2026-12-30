import { beforeAll, describe, expect, it } from 'vitest';
import type { Server } from 'node:http';
import { createApp } from '../../app.js';
import { getDb, initDb } from '../../db/index.js';
import { remember } from '../../services/memory.js';
import { mintDashboardToken } from '../helpers/auth.js';

let base: string; let token: string;
beforeAll(async () => {
  process.env.ENCRYPTION_KEY = '0'.repeat(64);
  initDb(':memory:');
  const server: Server = createApp().listen(0, '127.0.0.1');
  await new Promise(r => server.once('listening', r));
  server.unref();
  base = `http://127.0.0.1:${(server.address() as { port: number }).port}/api/memory`;
  token = mintDashboardToken('memory@example.com');
});
const api = async (method: string, path = '', body?: unknown, auth = true) => {
  const r = await fetch(base + path, { method, headers: { 'Content-Type': 'application/json', ...(auth ? { Authorization: `Bearer ${token}` } : {}) }, ...(body ? { body: JSON.stringify(body) } : {}) });
  return { status: r.status, body: await r.json() as any };
};

describe('/api/memory', () => {
  it('needs a session', async () => { expect((await api('GET', '', undefined, false)).status).toBe(401); });

  it('saves, accepts, pins and forgets', async () => {
    const a = await api('POST', '', { text: 'Renders go to the D drive.' });
    expect(a).toMatchObject({ status: 201, body: { status: 'active', source: 'you' } });
    const p = remember(getDb(), { kind: 'preference', text: 'Likes warm light.' }).memory!;
    expect((await api('PATCH', `/${p.id}`, { status: 'active', pinned: true })).body).toMatchObject({ status: 'active', pinned: true });
    expect((await api('PATCH', `/${p.id}`, { status: 'proposed' })).status).toBe(400);
    expect((await api('GET')).body).toMatchObject({ on: true, memories: [{ id: p.id }, { id: a.body.id }] });
    expect((await api('DELETE', `/${p.id}`)).status).toBe(200);
    expect((await api('DELETE', `/${p.id}`)).status).toBe(404);
  });

  it('says why something private is not kept', async () => {
    expect(await api('POST', '', { text: 'my password: hunter2hunter2' })).toMatchObject({ status: 400, body: { error: { message: expect.stringContaining('never remembered') } } });
  });

  it('gives a chat the lines that fit, and keeps file facts away from the cloud', async () => {
    remember(getDb(), { kind: 'fact', text: 'The render port is 8093.', source: 'pc' });
    expect((await api('POST', '/context', { query: 'render port', local: true })).body.text).toContain('8093');
    expect((await api('POST', '/context', { query: 'render port' })).body.text).not.toContain('8093');
    await api('PUT', '/on', { on: false });
    expect((await api('POST', '/context', { query: 'render port', local: true })).body.text).toBe('');
    await api('PUT', '/on', { on: true });
  });
});
