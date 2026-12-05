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
vi.mock('../api/client', async (actual) => {
  const real = await actual<typeof import('../api/client')>()
  return { ...real, authApi: { ...real.authApi, methods: async () => ({ password: true, providers: [] }) } }
})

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
