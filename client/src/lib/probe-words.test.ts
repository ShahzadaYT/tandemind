import { expect, it } from 'vitest'
import { probeWords, testSummary } from './probe-words'

it.each([
  ['NVIDIA API error 403: Authorization failed', 'Key refused'], ['API error 410: reached its end of life', 'No longer offered'],
  ['Google API error 503: The model is overloaded', 'Busy'], ['request timed out', 'No answer in time'],
  ['API error 402: insufficient credits', 'No credit left'], ['something odd', 'Did not answer'], [null, 'Did not answer'],
])('%s', (error, words) => { expect(probeWords(error)).toBe(words) })

it('counts each kind once', () => {
  expect(testSummary([{ status: 'working' }, { status: 'error' }, { status: 'unavailable' }, { status: 'unavailable', retired: true }]))
    .toBe('Tested 4 models: 1 working, 1 busy, try again later, 1 not answering, 1 gone for good and switched off')
})
