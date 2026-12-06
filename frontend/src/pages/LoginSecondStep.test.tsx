/**
 * konten 1.4.0: after a provider that is not trusted with the second factor the server parks the sign-in and sends the
 * browser to `/login?step=code`, naming the second step as the password step's answer does: `passkey=1` the account
 * has passkeys (the button "Sign in with a passkey"), `code=0` a passkey alone without recovery codes (no code field).
 */
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key, i18n: { language: 'de' } }) }))
vi.mock('../state/auth', () => ({ useAuth: () => ({ status: 'signedOut', me: null, refresh: async () => null }) }))
vi.mock('../lib/passkeys', () => ({ passkeysSupported: () => true, signInWithPasskey: vi.fn() }))
const seen = vi.hoisted(() => ({ providers: [] as { slug: string; label: string }[], codes: [] as string[] }))
vi.mock('../api/client', async (actual) => {
  const real = await actual<typeof import('../api/client')>()
  return {
    ...real,
    authApi: { ...real.authApi, methods: async () => ({ password: true, providers: seen.providers }) },
    totpApi: { ...real.totpApi, code: async (code: string) => void seen.codes.push(code) },
  }
})

import { Route, Routes } from 'react-router-dom'

import { LoginPage } from './AuthPages'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let root: Root
let host: HTMLDivElement

beforeEach(() => {
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
})

afterEach(() => {
  act(() => root.unmount())
  host.remove()
  seen.providers = []
  seen.codes = []
  vi.unstubAllGlobals()
})

async function open(address: string) {
  await act(async () => {
    root.render(
      <MemoryRouter initialEntries={[address]}>
        <LoginPage />
      </MemoryRouter>,
    )
  })
  await act(async () => undefined)
  const text = host.textContent ?? ''
  return { passkey: text.includes('account.passkeySignIn'), code: text.includes('account.code') }
}

describe('the second step after a provider', () => {
  it('asks the code alone where the account has no passkey', async () => {
    expect(await open('/login?step=code')).toEqual({ passkey: false, code: true })
  })

  it('offers the passkey beside the code where the account has one', async () => {
    expect(await open('/login?step=code&passkey=1')).toEqual({ passkey: true, code: true })
  })

  it('asks the passkey alone where it is the only second step and no code is left', async () => {
    expect(await open('/login?step=code&passkey=1&code=0')).toEqual({ passkey: true, code: false })
  })
})

/** A direct link opened without a session (the iPhone app paired in the browser) survives the provider. */
describe('the page a direct link asked for', () => {
  const pairing = '/app-connect?state=s-1&device=d-2'

  it('goes to the provider along with its button', async () => {
    seen.providers = [{ slug: 'sso', label: 'SSO' }]
    const assign = vi.fn()
    vi.stubGlobal('location', { ...window.location, assign })
    await open(`/login?next=${encodeURIComponent(pairing)}`)
    const button = [...host.querySelectorAll('button')].find((one) => one.textContent?.includes('oidc.login.button'))!
    act(() => button.click())
    expect(assign).toHaveBeenCalledWith(`/api/oidc/sso/start?next=${encodeURIComponent(pairing)}`)
  })

  it('is where the code step after a provider lands', async () => {
    await act(async () => {
      root.render(
        <MemoryRouter initialEntries={[`/login?step=code&next=${encodeURIComponent(pairing)}`]}>
          <Routes>
            <Route path="/login" element={<LoginPage />} />
            <Route path="/app-connect" element={<p>pairing page</p>} />
            <Route path="/" element={<p>first page</p>} />
          </Routes>
        </MemoryRouter>,
      )
    })
    await act(async () => undefined)
    const field = host.querySelector('input') as HTMLInputElement
    await act(async () => {
      const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!
      set.call(field, '123456')
      field.dispatchEvent(new Event('input', { bubbles: true }))
    })
    await act(async () => {
      host.querySelector('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
    })
    await act(async () => undefined)
    expect(seen.codes).toEqual(['123456'])
    expect(host.textContent).toContain('pairing page')
  })
})
