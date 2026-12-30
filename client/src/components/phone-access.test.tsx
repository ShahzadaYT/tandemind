// @vitest-environment jsdom
import { afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { I18nProvider } from '@/i18n'
import { PhoneRow } from './phone-access'

const shell = window as Window & { __TANDEMIND_HOME_NETWORK__?: unknown }
const off = { on: false, open: false, urls: ['http://192.168.1.161:31416'], link: null }
const on = { ...off, on: true, link: 'http://192.168.1.161:31416/#home=abcdefghijklmnopqrstuv' }
let root: Root, box: HTMLDivElement
beforeAll(() => { Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true }) })
beforeEach(() => { box = document.body.appendChild(document.createElement('div')); root = createRoot(box) })
afterEach(() => { act(() => root.unmount()); box.remove(); delete shell.__TANDEMIND_HOME_NETWORK__ })
const press = (label: string) => act(async () => { [...document.querySelectorAll('button')].find(b => b.textContent === label)!.click() })
const show = async (state: object, more: object = {}) => {
  shell.__TANDEMIND_HOME_NETWORK__ = { get: async () => state, ...more }
  await act(async () => { root.render(<I18nProvider><PhoneRow /></I18nProvider>) })
  await press('Open')
}
const text = () => document.body.textContent
const code = () => document.querySelector('svg[role=img]')

it('turns on with one press and shows the code', async () => {
  const set = vi.fn(async () => on)
  await show(off, { set })
  expect(text()).toMatch(/saved keys/)
  await press('Turn on')
  expect(set).toHaveBeenCalledExactlyOnceWith(true)
  expect(code()).not.toBeNull()
  expect(text()).toContain('Only devices that scanned the code get in.')
})

it('stays off and says why when Windows got no permission', async () => {
  await show(off, { set: async () => ({ ...off, error: 'Windows did not get your permission' }) })
  await press('Turn on')
  expect(document.querySelector('[role=alert]')?.textContent).toContain('did not get your permission')
  expect(code()).toBeNull()
})

it('says when the firewall or a public network keeps the phone out', async () => {
  const set = vi.fn(async () => on)
  await show({ ...on, blocked: true }, { set })
  await press('Let my phone in')
  expect(set).toHaveBeenCalledWith(true)
  expect(document.querySelector('[role=alert]')).toBeNull()
})

it('is not there in a browser on another device', async () => {
  await act(async () => { root.render(<I18nProvider><PhoneRow /></I18nProvider>) })
  expect(box.textContent).toBe('')
})
