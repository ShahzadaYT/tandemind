// @vitest-environment jsdom
import { afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { I18nProvider } from '@/i18n'
import { HomeNetworkRow } from './home-network-row'

const shell = window as Window & { __TANDEMIND_HOME_NETWORK__?: unknown }
let root: Root, box: HTMLDivElement
const set = vi.fn(async () => {})
beforeAll(() => { Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true }) })
beforeEach(() => { set.mockClear(); box = document.body.appendChild(document.createElement('div')); root = createRoot(box) })
afterEach(() => { act(() => root.unmount()); box.remove(); delete shell.__TANDEMIND_HOME_NETWORK__ })
const show = async (state?: object) => {
  if (state) shell.__TANDEMIND_HOME_NETWORK__ = { get: async () => state, set }
  await act(async () => { root.render(<I18nProvider><HomeNetworkRow /></I18nProvider>) })
}
const press = (label: string) => act(async () => { [...box.querySelectorAll('button')].find(b => b.textContent === label)!.click() })

it('says what it opens up and asks before turning on', async () => {
  await show({ on: false, urls: ['http://192.168.1.161:31416'] })
  expect(box.textContent).toMatch(/No password.*saved keys/)
  await press('Turn on')
  expect(set).not.toHaveBeenCalled()
  await press('Restart and turn on?')
  expect(set).toHaveBeenCalledWith(true)
})

it('shows the address while on, and turns off at once', async () => {
  await show({ on: true, urls: ['http://192.168.1.161:31416'] })
  expect(box.textContent).toContain('http://192.168.1.161:31416')
  await press('Turn off')
  expect(set).toHaveBeenCalledWith(false)
})

it('is not there in a browser on another device', async () => {
  await show()
  expect(box.textContent).toBe('')
})
