import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, describe, expect, it, vi } from 'vitest'

import type { NotifyView } from '../api/client'

const VIEW: NotifyView = {
  choices: { email: false, mention: true, invite: true, approval: true, tokens: true, tasks: false, tasks_time: '08:00', operator: false, share_mail: true },
  webhook: { set: false, host: '' },
  email: { possible: false, server: false, address: '' },
  operator: false,
}
// What the page shows and what it saved (the test of the mail of a share sets a view with mail possible).
const shown = vi.hoisted(() => ({ view: null as NotifyView | null, saved: [] as unknown[] }))

vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string) => key, i18n: { language: 'en' } }),
}))
vi.mock('../state/auth', () => ({ useAuth: () => ({ me: { role: 'member', email_proven: true } }) }))
vi.mock('../api/client', async (original) => {
  const real = await original<typeof import('../api/client')>()
  return {
    ...real,
    notifyApi: {
      get: () => Promise.resolve(shown.view ?? VIEW),
      save: (change: unknown) => {
        shown.saved.push(change)
        return Promise.resolve(shown.view ?? VIEW)
      },
      test: () => Promise.resolve({}),
    },
  }
})

// The row "iPhone und iPad" and the kinds per device come from the module geraete (an account without devices here).
vi.mock('../lib/devicesModule', () => ({
  DEVICES_API: '/api/devices',
  deviceRequest: (path: string) =>
    path === '/api/devices/app-devices' ? Promise.resolve({ devices: [], max: 30, app_store_url: '', has_app: true }) : Promise.reject(new Error(path)),
}))

import { NotifySettings } from './NotifySettings'

let root: Root | null = null
let host: HTMLDivElement | null = null

afterEach(() => {
  act(() => root?.unmount())
  host?.remove()
  root = null
  host = null
  shown.view = null
  shown.saved = []
})

async function show(): Promise<HTMLDivElement> {
  host = document.createElement('div')
  document.body.append(host)
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  await act(async () => {
    root = createRoot(host!)
    root.render(<NotifySettings />)
  })
  return host
}

describe('Which way', () => {
  it('has the row "iPhone and iPad" of the device module, which leads to the card Devices under Connections', async () => {
    host = document.createElement('div')
    document.body.append(host)
    ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
    await act(async () => {
      root = createRoot(host!)
      root.render(<NotifySettings />)
    })
    const ways = host.querySelector('#notify-ways')
    const box = ways?.querySelector('[data-testid="notify-devices-box"]')
    expect(box?.textContent).toContain('No device connected yet')
    expect(box?.querySelector('[data-testid="notify-devices"]')?.getAttribute('href')).toBe('/settings/connections#devices')
  })
})

describe('The mail of a share (1.20.0, module teilen)', () => {
  it('has its own switch in the module\'s words, on with mail off, and saves only itself', async () => {
    shown.view = { ...VIEW, email: { possible: true, server: true, address: 'anna@example.com' } }
    const page = await show()
    const ways = page.querySelector('#notify-ways')!
    const mail = ways.querySelector<HTMLInputElement>('[data-testid="share-mail"]')!
    expect(mail.checked).toBe(true)
    expect(mail.disabled).toBe(false)
    expect(ways.querySelector(`label[for="${mail.id}"]`)?.textContent).toBe('When somebody shares something with you')
    await act(async () => mail.click())
    expect(shown.saved).toEqual([{ choices: { share_mail: false } }])
  })

  it('is locked without a way for mail and says why', async () => {
    const page = await show()
    const mail = page.querySelector<HTMLInputElement>('[data-testid="share-mail"]')!
    expect(mail.checked).toBe(false)
    expect(mail.disabled).toBe(true)
    expect(page.querySelector('#notify-ways')?.textContent).toContain('notify.emailNoServer')
  })
})
