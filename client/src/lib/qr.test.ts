import { expect, it } from 'vitest'
import { createHash } from 'node:crypto'
import { qrSquares } from './qr'

// These squares were read back with OpenCV's QR reader on 2026-12-30: right text, so any change to them is a break.
it.each([
  ['http://192.168.100.200:65535/#home=abcdefghijklmnopqrstuv', '2804e0cb86805df7'],
  ['http://10.0.0.2:31416/#home=', 'f625c88974a0fb26'],
])('draws the same readable code for %s', (text, sum) => {
  const squares = qrSquares(text).flat().map(on => (on ? '1' : '0')).join('')
  expect(createHash('sha256').update(squares).digest('hex').slice(0, 16)).toBe(sum)
})

it('says so when the address does not fit', () => { expect(() => qrSquares('x'.repeat(63))).toThrow(/Too long/) })
