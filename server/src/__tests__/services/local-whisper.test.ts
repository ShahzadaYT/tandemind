import { expect, it } from 'vitest';
import { cutPoints } from '../../services/local-whisper.js';

it('cuts long sound in a pause, and only without one in the middle of speech', () => {
  expect(cutPoints([3, 12, 18, 26], 15)).toEqual([]);
  expect(cutPoints([3, 12, 18, 26, 37], 50)).toEqual([18, 37]);
  expect(cutPoints([], 50)).toEqual([20, 40]);
  expect(cutPoints([2], 30)).toEqual([20]); // too early to be worth a piece
});
