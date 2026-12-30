import { beforeEach, describe, expect, it } from 'vitest';
import { getDb, initDb } from '../../db/index.js';
import { failuresLike, forget, getMemory, listMemories, memoryBlock, recall, remember, updateMemory } from '../../services/memory.js';

const db = () => getDb();
beforeEach(() => { process.env.DEV_MODE = 'true'; initDb(':memory:'); });

describe('memory', () => {
  it('saves a fact and finds it by other forms of its words', () => {
    const saved = remember(db(), { kind: 'fact', text: 'Videos are rendered with MythicFrame on port 4200.' });
    expect(saved).toMatchObject({ saved: true, memory: { kind: 'fact', status: 'active', pinned: false } });
    const hits = recall(db(), 'how do I render a video?');
    expect(hits[0]).toMatchObject({ id: saved.memory!.id, kind: 'fact' });
    expect(recall(db(), 'banana')).toEqual([]);
    expect(recall(db(), '"AND ( * -')).toEqual([]); // no search syntax reaches the database
  });

  it('updates what it already knows instead of saving it twice', () => {
    const a = remember(db(), { kind: 'fact', text: 'The render queue handles one job at a time.' });
    const b = remember(db(), { kind: 'fact', text: 'the render queue handles one job at a time' });
    expect(b.memory!.id).toBe(a.memory!.id);
    expect(listMemories(db())).toHaveLength(1);
    remember(db(), { kind: 'fact', text: 'Voice cloning uses a separate model.' });
    expect(listMemories(db())).toHaveLength(2);
  });

  it('asks before keeping a taste, and needs proof for something built', () => {
    expect(remember(db(), { kind: 'preference', text: 'Likes warm colours in videos.' }).memory!.status).toBe('proposed');
    expect(remember(db(), { kind: 'preference', text: 'Wants short test clips.', confirmed: true }).memory!.status).toBe('active');
    expect(remember(db(), { kind: 'built', text: 'Built a CSV importer.' }).memory!.status).toBe('proposed');
    expect(remember(db(), { kind: 'built', text: 'Built a PDF reader.', evidence: 'npm test: 12 passed' }).memory!.status).toBe('active');
    expect(recall(db(), 'warm colours')).toEqual([]); // proposals are not used until accepted
    expect(memoryBlock(db(), { query: 'warm colours' })).toBe('');
  });

  it('never keeps private words or keys', () => {
    expect(remember(db(), { kind: 'fact', text: 'Wrote an uncensored scene.' })).toMatchObject({ saved: false, reason: expect.any(String) });
    expect(remember(db(), { kind: 'fact', text: 'The key is sk-abcdefghijklmnopqrstuvwxyz123456' }).saved).toBe(false);
    expect(remember(db(), { kind: 'fact', text: 'password: hunter2hunter2' }).saved).toBe(false);
    expect(remember(db(), { kind: 'fact', text: '  ' }).saved).toBe(false);
    expect(listMemories(db())).toHaveLength(0);
  });

  it('puts corrections in every prompt, then what fits the question, inside a small budget', () => {
    remember(db(), { kind: 'correction', text: 'Never render while the daily channel run is on.', confirmed: true });
    remember(db(), { kind: 'fact', text: 'Dubbing uses the F5 voice model.' });
    remember(db(), { kind: 'fact', text: 'Gardening happens on Sundays.' });
    const block = memoryBlock(db(), { query: 'which voice model does dubbing use' });
    expect(block).toContain('Never render while the daily channel run is on.');
    expect(block).toContain('F5 voice model');
    expect(block).not.toContain('Gardening');
    for (let i = 0; i < 60; i++) remember(db(), { kind: 'fact', text: `Dubbing note number ${i}: speaker ${i * 7} uses preset ${i * 13} with a longer explanation behind it.` });
    expect(memoryBlock(db(), { query: 'dubbing voice', maxChars: 1400 }).length).toBeLessThanOrEqual(1400);
    expect(memoryBlock(db(), { query: 'dubbing voice', maxChars: 1400 })).toContain('Never render while');
  });

  it('keeps what belongs to one folder in that folder', () => {
    remember(db(), { kind: 'fact', text: 'Tests run with pytest.', scope: 'D:\\AI\\one' });
    expect(recall(db(), 'pytest tests', { scope: 'd:/ai/one/' })).toHaveLength(1);
    expect(recall(db(), 'pytest tests', { scope: 'D:/AI/two' })).toHaveLength(0);
    expect(recall(db(), 'pytest tests')).toHaveLength(0);
  });

  it('remembers a failure and warns when the same thing is tried again', () => {
    remember(db(), { kind: 'lesson', text: 'Running npm run build in the desktop folder fails: run stage:client first.', scope: 'D:/AI/one' });
    expect(failuresLike(db(), 'npm run build', 'D:/AI/one')[0]).toContain('stage:client first');
    expect(failuresLike(db(), 'git status', 'D:/AI/one')).toEqual([]);
    expect(failuresLike(db(), 'npm run build', 'D:/AI/two')).toEqual([]);
  });

  it('can be read, changed, accepted and deleted, and the search follows', () => {
    const { memory } = remember(db(), { kind: 'preference', text: 'Likes blue titles.' });
    updateMemory(db(), memory!.id, { status: 'active', text: 'Likes green titles.', pinned: true });
    expect(getMemory(db(), memory!.id)).toMatchObject({ text: 'Likes green titles.', status: 'active', pinned: true });
    expect(recall(db(), 'green titles')).toHaveLength(1);
    expect(recall(db(), 'blue')).toHaveLength(0);
    expect(forget(db(), memory!.id)).toBe(true);
    expect(forget(db(), memory!.id)).toBe(false);
    expect(recall(db(), 'green titles')).toHaveLength(0);
  });
});
