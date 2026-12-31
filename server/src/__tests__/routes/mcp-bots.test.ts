import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { Server } from 'node:http';
import { createApp } from '../../app.js';
import { getUnifiedApiKey, initDb, setSetting } from '../../db/index.js';
import { setAgentChatForTests } from '../../routes/agent.js';
import { loadRecipes } from '../../services/recipes.js';
import { loadSchedules, tick } from '../../services/schedules.js';

// Claude and other MCP clients set up, start and read the user's bots.
describe('bots over MCP', () => {
  let server: Server; let port: number; let work: string;
  const tool = async (name: string, args: object = {}) => {
    const res = await fetch(`http://127.0.0.1:${port}/mcp`, { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${getUnifiedApiKey()}` }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }) });
    const { result } = await res.json() as any;
    const text = result.content[0].text as string;
    return result.isError ? { error: text } : JSON.parse(text);
  };
  beforeAll(async () => {
    process.env.ENCRYPTION_KEY = '0'.repeat(64);
    initDb(':memory:');
    setSetting('enable_mcp', '1');
    work = fs.mkdtempSync(path.join(os.tmpdir(), 'mcp-bots-'));
    server = createApp().listen(0, '127.0.0.1');
    await new Promise<void>(r => (server.listening ? r() : server.once('listening', () => r())));
    port = (server.address() as { port: number }).port;
  });
  afterAll(() => { setAgentChatForTests(null); server.close(); fs.rmSync(work, { recursive: true, force: true }); });

  const bots = () => [
    { name: 'Scout', job: 'Find news about {topic}.', values: { topic: 'video tools' }, web: true, max_steps: 40, model: 'cloud', note: 'Free ones first.' },
    { name: 'Writer', job: 'Write a script.', model: 'cloud' },
  ];

  it('saves nothing at all when one bot is wrong', async () => {
    const r = await tool('save_bot_team', { name: 'Bad', folder: work, bots: [bots()[1], { ...bots()[0], values: {} }] });
    expect(r.error).toContain('Fill in: topic');
    expect((await tool('save_bot_team', { name: 'Bad', folder: path.join(work, 'nope'), bots: bots() })).error).toContain('does not exist');
    expect((await tool('save_bot_team', { name: 'Bad', folder: work, bots: [{ name: 'x' }] })).error).toContain('Bot 1 needs');
    expect((await tool('save_bot_team', { name: 'Bad' })).error).toBeTruthy();
    expect(loadRecipes()).toEqual([]);
    expect(loadSchedules()).toEqual([]);
  });

  it('creates a team, changes it, runs it and reads the reports', async () => {
    const made = await tool('save_bot_team', { name: 'Script', folder: work, bots: bots() });
    expect(made).toMatchObject({ name: 'Script', when: { every: 'never' }, status: 'not run yet', bots: [{ name: 'Scout', values: { topic: 'video tools' }, web: true, max_steps: 40, model: 'cloud', note: 'Free ones first.' }, { name: 'Writer', web: false }] });
    expect(loadSchedules()[0].runId).toBeUndefined();

    // Only the name: the bots stay. Then the bots as they were listed, with one value changed: no new jobs.
    expect(await tool('save_bot_team', { team_id: made.team_id, name: 'Script 2' })).toMatchObject({ name: 'Script 2', bots: made.bots });
    const [scout, writer] = made.bots;
    const changed = await tool('save_bot_team', { team_id: made.team_id, bots: [{ ...scout, values: { topic: 'voice tools' } }, writer] });
    expect(changed).toMatchObject({ name: 'Script 2', bots: [{ values: { topic: 'voice tools' }, note: 'Free ones first.' }, {}] });
    expect(loadRecipes()).toHaveLength(2);
    expect(await tool('list_bot_teams')).toHaveLength(1);

    const tasks: string[] = [];
    setAgentChatForTests(async m => { tasks.push(m.map(x => String(x.content ?? '')).join('\n')); return { content: `Report ${tasks.length}`, toolCalls: [] }; });
    expect((await tool('run_bot_team', { team_id: made.team_id, bot: 1 })).error).toContain('needs a message');
    expect(await tool('run_bot_team', { team_id: made.team_id })).toMatchObject({ status: 'running', at_bot: 1 });
    let r: any;
    for (let i = 0; i < 100; i++) {
      await new Promise(z => setTimeout(z, 30));
      tick(port);
      r = await tool('bot_team_reports', { team_id: made.team_id });
      if (r.status !== 'running') break;
    }
    expect(r.status).toBe('done');
    expect(r.chat.filter((l: any) => l.who === 'bot').map((l: any) => [l.name, l.text])).toEqual([['Scout', 'Report 1'], ['Writer', 'Report 2']]);
    expect(tasks[0]).toContain('Find news about voice tools.');
    expect(tasks[0]).toContain('Free ones first.');
    expect(tasks[1]).toContain('Report 1');
  });

  it('says so when the team does not exist', async () => {
    for (const t of ['run_bot_team', 'bot_team_reports']) expect((await tool(t, { team_id: 'nope' })).error).toContain('Team not found');
    expect((await tool('save_bot_team', { team_id: 'nope', name: 'x' })).error).toContain('Team not found');
  });
});
