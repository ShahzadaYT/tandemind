import { expect, it } from 'vitest'
import { clampSide } from '@/hooks/use-side-width'

it('keeps a side bar usable, whatever was saved', () => {
  expect(clampSide(300, 260)).toBe(300)
  expect(clampSide(20, 260)).toBe(180)
  expect(clampSide(9000, 260)).toBe(520)
  expect(clampSide(NaN, 260)).toBe(260)
})
