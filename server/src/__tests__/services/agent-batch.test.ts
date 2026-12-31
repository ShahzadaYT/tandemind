import { describe, expect, it } from 'vitest';
import { noteResults } from '../../services/agent-media.js';

const tools = ['ext_mythicframe_mf_create', 'ext_mythicframe_mf_job'];
const note = (args: Record<string, unknown>, answer: unknown) => noteResults([], tools[0]!, args, JSON.stringify(answer), tools);

describe('a batch sent to MythicFrame', () => {
  it('follows every job of it, with the words of its own item', () => {
    const items = Array.from({ length: 13 }, (_, i) => ({ prompt: `Cup ${i + 1}.`, quality: 'fast' }));
    const jobs = items.slice(1).map((_, i) => ({ item: i + 2, id: `job_${i + 2}`, model_name: 'z' })); // item 1 was refused
    const got = note({ task: 'batch', prompt: 'Soft light.', items }, { jobs });
    expect(got).toHaveLength(12);
    expect(got[0]).toMatchObject({ key: 'job_2', state: 'waiting', prompt: 'Cup 2. Soft light.', made: 'quality fast', model: 'z' });
  });
  it('follows the scenes of a film as one result', () => {
    const got = note({ task: 'batch', join: true, prompt: 'A grey coat.', items: [{ prompt: 'One.' }, { prompt: 'Two.' }] }, { job: { id: 'film_1' }, scenes: 2 });
    expect(got).toMatchObject([{ key: 'film_1', prompt: 'One. Two. A grey coat.' }]);
    expect(got).toHaveLength(1);
  });
});
