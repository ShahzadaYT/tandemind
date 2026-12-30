export type ProbeStatus = 'working' | 'unavailable' | 'unknown' | null

/** Why a cloud model did not answer its last test, in a few words. The provider's own text goes in a tooltip. */
export function probeWords(error?: string | null): string {
  const e = error ?? ''
  if (/\b(401|403)\b|unauthori[sz]ed|forbidden/i.test(e)) return 'Key refused'
  if (/\b(404|410)\b|end.of.life|deprecated|not found/i.test(e)) return 'No longer offered'
  if (/\b402\b|insufficient|credit|billing/i.test(e)) return 'No credit left'
  if (/\b(429|502|503|504|529)\b|overloaded|rate.?limit|quota/i.test(e)) return 'Busy'
  if (/time[d ]*out|timeout|abort/i.test(e)) return 'No answer in time'
  return 'Did not answer'
}

/** One line for the message after a test run. */
export function testSummary(outcomes: { status: string; retired?: boolean }[]): string {
  const n = (f: (o: { status: string; retired?: boolean }) => boolean) => outcomes.filter(f).length
  const parts = [
    `${n(o => o.status === 'working')} working`,
    ...[[n(o => o.status === 'error'), 'busy, try again later'], [n(o => o.status === 'unavailable' && !o.retired), 'not answering'], [n(o => !!o.retired), 'gone for good and switched off']]
      .filter(([k]) => k).map(([k, w]) => `${k} ${w}`),
  ]
  return `Tested ${outcomes.length} models: ${parts.join(', ')}`
}
