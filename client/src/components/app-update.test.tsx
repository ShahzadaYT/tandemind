// @vitest-environment jsdom
import { afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { I18nProvider } from '@/i18n'
import { AppUpdateRow } from './app-update-row'
import { UpdateBanner } from './update-banner'

const shell = window as Window & { __FREEAPI_DESKTOP__?: boolean; __FREEAPI_VERSION__?: string | null }
let root: Root, box: HTMLDivElement, progress: object, latest: string, posts: number
let install: () => Promise<Response>

beforeAll(() => { Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true }) })
beforeEach(() => {
  localStorage.clear()
  shell.__FREEAPI_DESKTOP__ = true; shell.__FREEAPI_VERSION__ = '1.5.0'
  latest = '1.5.1'; posts = 0; progress = { phase: 'downloading', percent: 42 }
  install = () => new Promise(() => {})
  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
    if (init?.method === 'POST') { posts++; return install() }
    if (url.endsWith('/progress')) return Response.json(progress)
    return Response.json({ current: '1.5.0', latest, tag: `v${latest}`, newer: latest !== '1.5.0' })
  }))
  box = document.body.appendChild(document.createElement('div'))
  root = createRoot(box)
})
afterEach(() => { act(() => root.unmount()); box.remove(); delete shell.__FREEAPI_DESKTOP__; delete shell.__FREEAPI_VERSION__; vi.unstubAllGlobals() })

const show = async (el: React.ReactElement) => { await act(async () => { root.render(<QueryClientProvider client={new QueryClient()}><I18nProvider>{el}</I18nProvider></QueryClientProvider>) }) }
const press = async (label: RegExp) => { const b = [...box.querySelectorAll('button')].find(x => label.test(x.textContent ?? '')); expect(b, String(label)).toBeDefined(); await act(async () => { b!.click() }) }
const sees = (re: RegExp) => vi.waitFor(async () => { await act(async () => { await new Promise(r => setTimeout(r, 20)) }); expect(box.textContent).toMatch(re) }, 3000)

it('shows both versions, then the download, then the install', async () => {
  await show(<UpdateBanner />)
  await sees(/Version 1\.5\.1 is ready.*You have 1\.5\.0/)
  await press(/Update and restart/)
  await sees(/Downloading 42%/)
  progress = { phase: 'installing', percent: 100 }
  await sees(/closes and opens again/)
  expect(posts).toBe(1)
})

it('stays away when this is the newest version', async () => {
  latest = '1.5.0'
  await show(<UpdateBanner />)
  await act(async () => { await new Promise(r => setTimeout(r, 50)) })
  expect(box.textContent).toBe('')
})

it('shows a failed download and a crashed installer, and lets you try again', async () => {
  install = async () => Response.json({ error: { message: 'does not match its checksum' } }, { status: 502 })
  await show(<UpdateBanner />)
  await sees(/1\.5\.1/)
  await press(/Update and restart/)
  await sees(/checksum/)
  install = async () => Response.json({ tag: 'v1.5.1' })
  progress = { phase: 'failed', percent: 0, error: 'The installer stopped before it was done' }
  await press(/Update and restart/)
  await sees(/installer stopped/)
  await press(/Update and restart/)
  expect(posts).toBe(3)
})

it('names the version in Settings and asks before restarting', async () => {
  await show(<AppUpdateRow />)
  expect(box.textContent).toMatch(/Tandemind 1\.5\.0/)
  await press(/Check for updates/)
  await sees(/Version 1\.5\.1 is ready to install/)
  await press(/Update now/)
  expect(posts).toBe(0)
  await press(/Restart and update/)
  expect(posts).toBe(1)
})
