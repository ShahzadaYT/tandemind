import { describe, expect, it } from 'vitest';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { reviewResult } from '../../services/agent-review.js';

const hasFfmpeg = (() => { try { execFileSync('ffmpeg', ['-version'], { stdio: 'ignore' }); return true; } catch { return false; } })();

describe.skipIf(!hasFfmpeg)('looking at a result', () => {
  it('asks once more when the model never gets to its answer, and gives up after that', async () => {
    const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'look-test-')), 'a.png');
    execFileSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'color=red:s=64x64', '-frames:v', '1', file]);
    const photo = { key: 'a', kind: 'image', state: 'done', path: file, prompt: 'A red wall' } as unknown as Parameters<typeof reviewResult>[0];
    const answers = (...said: string[]) => async () => said.shift()!;
    const signal = AbortSignal.timeout(20_000);
    expect(await reviewResult(photo, answers('Let me look {carefully', '{"problems":[]}'), signal)).toEqual({ state: 'done', problems: [] });
    expect(await reviewResult(photo, answers('hm', 'hm'), signal)).toBeUndefined();
    fs.rmSync(path.dirname(file), { recursive: true, force: true });
  });
});
