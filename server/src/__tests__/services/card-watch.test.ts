import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { initDb, setSetting } from '../../db/index.js';
import { CardWatch, friendlyName, lastSpeed, parsePmon, setWatch, usualSeconds, WATCH_MS, type CardReading } from '../../services/card-watch.js';

const card = (load: number, othersMiB = 8000, name = 'ComfyUI', pid = 7): CardReading => ({ users: [{ pid, name, load }, { pid: 8, name: 'obs64', load: 5 }], othersMiB, freeMiB: 16000 - othersMiB });

let t = 0;
/** The same reading for a number of seconds. */
const during = (w: CardWatch, r: CardReading | null, seconds: number, slow = false) => { for (const end = t + seconds * 1000; t < end; t += WATCH_MS) w.look(r, t, slow); return w.guest?.name ?? null; };

beforeAll(() => { process.env.ENCRYPTION_KEY = '0'.repeat(64); initDb(':memory:'); });
beforeEach(() => { t = 1_000_000; setSetting('hub_card_known', '{}'); });

describe('who gets the graphics card', () => {
  it('makes room for a render after a few seconds, and comes back when it is quiet', () => {
    const w = new CardWatch();
    expect(during(w, card(90), 6)).toBeNull();
    expect(during(w, card(90), 3)).toBe('ComfyUI');
    expect(during(w, card(90), 600)).toBe('ComfyUI');
    expect(during(w, card(0, 1500), 12)).toBe('ComfyUI');
    expect(during(w, card(0, 1500), 9)).toBeNull();
  });

  it('a short spike, or a busy desktop that holds little memory, changes nothing', () => {
    const w = new CardWatch();
    during(w, card(90), 6); during(w, card(0), 30);
    expect(during(w, card(90), 6)).toBeNull();
    expect(during(new CardWatch(), card(49, 1600, 'Antigravity'), 60)).toBeNull();
    expect(during(new CardWatch(), card(90, 9000, 'dwm'), 60)).toBeNull();
  });

  it('sees a render that works in pulses (measured on this PC: models come and go, little computing in between)', () => {
    const w = new CardWatch();
    const seen = [[4961, 0], [6579, 0], [8303, 99], [4327, 93], [2377, 0], [4937, 0], [8778, 0], [13781, 0], [3732, 0], [5783, 5]].map(([mib, load]) => {
      const r = card(load!, mib!); r.users.push({ pid: 9, name: 'Antigravity', load: 18 });
      w.look(r, t += WATCH_MS); return w.guest?.name ?? null;
    });
    expect(seen.slice(0, 3)).toEqual([null, null, null]);
    expect(seen.slice(3)).toEqual(Array(7).fill('ComfyUI'));
  });

  it('does not take the coming and going of its own model for somebody else', () => {
    const w = new CardWatch();
    for (const mib of [1000, 9000, 1000, 9000, 1000, 9000]) w.look(card(0, mib), t += WATCH_MS, false, true);
    expect(w.guest).toBeNull();
  });

  it('acts at once on a smaller load when the model has become slow', () => {
    const w = new CardWatch();
    expect(w.look(card(20), t, true)?.name).toBe('ComfyUI');
  });

  it('a pause between two clips does not bring the model back', () => {
    const w = new CardWatch();
    during(w, card(90), 9);
    for (let i = 0; i < 5; i++) { during(w, card(0), 12); expect(during(w, card(90), 6)).toBe('ComfyUI'); }
  });

  it('waits longer each time for a program that came back too soon', () => {
    const w = new CardWatch();
    during(w, card(90), 9); during(w, card(0, 1500), 21);
    expect(w.guest).toBeNull();
    expect(during(w, card(90), 9)).toBe('ComfyUI');
    expect(during(w, card(0, 1500), 24)).toBe('ComfyUI');
    expect(during(w, card(0, 1500), 12)).toBeNull();
  });

  it('a finished program that keeps its memory does not block for ever, nor does a silent driver', () => {
    const w = new CardWatch();
    during(w, card(90), 9);
    expect(during(w, card(0, 8000), 60)).toBe('ComfyUI');
    expect(during(w, card(0, 8000), 24)).toBeNull();
    const blind = new CardWatch();
    during(blind, card(90), 9);
    expect(during(blind, null, 36)).toBeNull();
  });

  it('"use it anyway" holds until that program is quiet, and twice means always', () => {
    const w = new CardWatch();
    during(w, card(90), 9);
    expect(w.overrule()).toBe(true);
    expect(during(w, card(90), 120)).toBeNull();
    during(w, card(0), 66);
    expect(during(w, card(90), 9)).toBe('ComfyUI');
    w.overrule();
    during(w, card(0), 66);
    expect(during(w, card(90), 60)).toBeNull();
    setWatch(true);
    expect(during(w, card(90), 9)).toBe('ComfyUI');
  });

  it('learns how long a program usually needs', () => {
    const w = new CardWatch();
    during(w, card(90), 309);
    during(w, card(0, 1500), 120);
    expect(usualSeconds('ComfyUI')).toBeUndefined();
    during(w, card(90), 309);
    during(w, card(0, 1500), 120);
    expect(usualSeconds('ComfyUI')).toBeGreaterThan(280);
    expect(usualSeconds('ComfyUI')).toBeLessThan(320);
  });
});

it('reads the list of the driver, whatever number of columns it has', () => {
  const text = `# gpu         pid   type     sm    mem    enc    dec    jpg    ofa    command \n# Idx           #    C/G      %      %      %      %      %      %    name \n    0       1728   C+G      -      -      -      -      -      -    obs64.exe      \n    0      40580     C     97     60      -      -      -      -    python.exe     \n    0      31260   C+G      -      -      -      -      -      -    NVIDIA Overlay.\n`;
  expect(parsePmon(text)).toEqual([{ pid: 1728, name: 'obs64', load: 0 }, { pid: 40580, name: 'python', load: 97, compute: true }, { pid: 31260, name: 'NVIDIA Overlay.', load: 0 }]);
  expect(parsePmon('')).toEqual([]);
  expect(friendlyName('python', 'D:\\AI\\ComfyUI-h3image\\python_embeded\\python.exe')).toBe('ComfyUI');
  expect(friendlyName('python', 'C:\\Python312\\python.exe')).toBe('A Python program');
  expect(friendlyName('Cyberpunk', 'C:\\Games\\Cyberpunk2077.exe')).toBe('Cyberpunk2077');
});

it('reads the speed of the last real answer', () => {
  const line = (ms: number, n: number, s: number) => `2.15 I slot print_timing: id  0 | task 1 |        eval time =    ${ms} ms /   ${n} tokens (   44.16 ms per token,    ${s} tokens per second)`;
  expect(lastSpeed([`x | prompt eval time =     785.61 ms /   442 tokens (    1.78 ms per token,   562.62 tokens per second)`, line(4990.01, 114, 22.65), line(10, 4, 400)].join('\n'))).toBe(22.65);
  expect(lastSpeed('')).toBeUndefined();
});
