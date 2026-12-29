import { describe, expect, it } from 'vitest'
import { createEndDetector } from './voice'
import { nextSentence, spokenText } from './tts'

/** Runs loudness values, 50 ms each, and says after how many ms it stopped. */
function run(levels: [number, number][]) {
  const step = createEndDetector()
  let ms = 0
  for (const [rms, forMs] of levels) for (let t = 0; t < forMs; t += 50) {
    ms += 50
    const s = step(rms)
    if (s !== 'listening') return [s, ms]
  }
  return ['listening', ms]
}

describe('end of speech', () => {
  it('stops 1.5 s after the last word, not in a short pause', () => {
    expect(run([[0.004, 500], [0.1, 2000], [0.004, 900], [0.1, 1000], [0.004, 3000]])).toEqual(['ended', 5900])
  })
  it('does not take a click for speech', () => {
    expect(run([[0.3, 50], [0.004, 12_000]])).toEqual(['nothing', 10_000])
  })
  it('learns a loud room', () => {
    expect(run([[0.011, 2000], [0.15, 1000], [0.013, 2000]])[0]).toBe('ended')
  })
})

describe('reading aloud', () => {
  it('drops what makes no sense out loud', () => {
    expect(spokenText('## Plan\n\n- **First** see [the docs](https://x.y/z) [1]\n\n```js\nlet a\n```\nUse `npm`. https://a.b')).toBe('Plan. First see the docs. Use npm.')
  })
  it('hands out whole sentences while an answer streams', () => {
    expect(nextSentence('Version 3.5 is out. It is')).toEqual(['Version 3.5 is out.', ' It is'])
    expect(nextSentence('Not done yet')).toBeNull()
    expect(nextSentence('```js\nlet a = 1. Then')).toBeNull()
  })
})
