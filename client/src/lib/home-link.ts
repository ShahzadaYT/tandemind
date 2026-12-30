import { API_BASE } from '@/lib/api'

// The QR code opens /#home=<code>. The code is kept on the device, so it signs itself in again
// after a month, and goes into the home-screen icon, which on an iPhone starts with nothing saved.
const KEY = 'tandemind_home_code'
let scanned = false

export function readHomeLink(): void {
  const code = /^#home=([\w-]{0,64})$/.exec(location.hash)?.[1]
  if (code !== undefined) {
    scanned = true
    try { localStorage.setItem(KEY, code) } catch { /* private window: works until it closes */ }
    history.replaceState(null, '', location.pathname + location.search)
  }
  const saved = homeCode() ?? code
  if (saved != null) document.querySelector('link[rel=manifest]')?.setAttribute('href', `${API_BASE}/home.webmanifest?home=${saved}`)
}

export function homeCode(): string | null {
  try { return localStorage.getItem(KEY) } catch { return null }
}

/** Right after a scan: go on under the PC's name if this phone can find it, because the number can change. */
export async function moveToName(name: string | null | undefined): Promise<void> {
  if (!scanned || !name || location.hostname === name) return
  scanned = false
  const there = `${location.protocol}//${name}:${location.port}`
  try {
    await fetch(`${there}/favicon.svg`, { mode: 'no-cors', cache: 'no-store', signal: AbortSignal.timeout(2000) })
    location.replace(`${there}/#home=${homeCode() ?? ''}`)
    await new Promise(() => {}) // the page is leaving
  } catch { /* this phone does not know the name: the number works too */ }
}
