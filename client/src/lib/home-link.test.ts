// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { homeCode, moveToName, readHomeLink } from './home-link'

beforeEach(() => { localStorage.clear(); document.head.innerHTML = '<link rel="manifest" href="/home.webmanifest">' })
afterEach(() => { vi.unstubAllGlobals(); history.replaceState(null, '', '/') })
const manifest = () => document.querySelector('link')!.getAttribute('href')

it('keeps the scanned code, takes it out of the address and puts it in the home-screen icon', () => {
  history.replaceState(null, '', '/agent?tab=recipes#home=abc_-9')
  readHomeLink()
  expect(homeCode()).toBe('abc_-9')
  expect(location.pathname + location.search + location.hash).toBe('/agent?tab=recipes')
  expect(manifest()).toBe('/home.webmanifest?home=abc_-9')
})

it('leaves an ordinary visit and a strange link alone', () => {
  for (const url of ['/', '/#home=<script>', '/#section']) {
    history.replaceState(null, '', url)
    readHomeLink()
    expect(homeCode()).toBeNull()
    expect(manifest()).toBe('/home.webmanifest')
  }
})

it('stays on the number when the phone cannot find the PC by name, and asks only right after a scan', async () => {
  const fetch = vi.fn(async () => { throw new TypeError('no such name') })
  vi.stubGlobal('fetch', fetch)
  history.replaceState(null, '', '/#home=abc')
  readHomeLink()
  await moveToName('gaming-pc.local')
  await moveToName('gaming-pc.local') // a later visit does not ask again
  expect(fetch).toHaveBeenCalledOnce()
  expect(location.hostname).toBe('localhost')
})
