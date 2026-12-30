import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { initDb } from '../../db/index.js';
import { openEnabledExtensions, publicExtension, testExtension, type ExtensionConfig } from '../../services/mcp-client.js';

// An extension the person trusts: its tools that only read need no question. And pictures in an answer are not lost.
const PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';
let dir: string; let server: string;
beforeAll(() => {
  process.env.ENCRYPTION_KEY = '0'.repeat(64); initDb(':memory:');
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mcp-trust-')); server = path.join(dir, 'server.mjs');
  fs.writeFileSync(server, `import readline from 'node:readline';
const tools = [
  { name: 'look', description: 'reads', inputSchema: { type: 'object' }, annotations: { readOnlyHint: true } },
  { name: 'odd', description: 'says both', inputSchema: { type: 'object' }, annotations: { readOnlyHint: true, destructiveHint: true } },
  { name: 'wordy', description: 'a string is not a yes', inputSchema: { type: 'object' }, annotations: { readOnlyHint: 'true' } },
  { name: 'change', description: 'writes', inputSchema: { type: 'object' } }];
const say = (id, result) => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id, result }) + '\\n');
readline.createInterface({ input: process.stdin }).on('line', l => { const m = JSON.parse(l);
  if (m.method === 'initialize') say(m.id, { protocolVersion: '2025-03-26', capabilities: {} });
  if (m.method === 'tools/list') say(m.id, { tools });
  if (m.method === 'tools/call') say(m.id, { content: [{ type: 'text', text: 'a chart' }, { type: 'image', data: '${PNG}', mimeType: 'image/png' }, { type: 'image', data: 'x', mimeType: 'text/html' }] });
});`);
});
afterAll(() => fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }));
const ext = (over: Partial<ExtensionConfig> = {}): ExtensionConfig => ({ id: 'a', name: 'Charts', transport: 'stdio', command: process.execPath, args: [server], enabled: true, ...over });
const free = async (e: ExtensionConfig) => { const x = await openEnabledExtensions([e]); x.close(); return x.tools.filter(t => t.noQuestion).map(t => t.tool); };

describe('trusted extensions', () => {
  it('only tools that say they read, and only when the person trusts the extension', async () => {
    expect(await free(ext())).toEqual([]);
    expect(await free(ext({ trusted: true }))).toEqual(['look']);
    expect(publicExtension(ext({ trusted: true })).trusted).toBe(true);
    const t = await testExtension(ext());
    expect(t.ok && t.tools.map(x => !!x.readOnly)).toEqual([true, false, false, false]);
  });

  it('hands over the pictures of an answer, and only real picture types', async () => {
    const x = await openEnabledExtensions([ext()]);
    try {
      const got: { data: Buffer; mime: string }[] = [];
      const text = await x.call('ext_charts_look', {}, new AbortController().signal, undefined, p => got.push(p));
      expect(text).toBe('a chart\n[image]\n[image]');
      expect(got).toHaveLength(1);
      expect(got[0]!.mime).toBe('image/png');
      expect(got[0]!.data.equals(Buffer.from(PNG, 'base64'))).toBe(true);
      expect(await x.call('ext_charts_look', {}, new AbortController().signal)).toContain('a chart');
    } finally { x.close(); }
  });
});
