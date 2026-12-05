/**
 * The page an account sees while the operator requires a second factor it has not set up yet (konten 1.4.0, E70):
 * beside the authenticator app the box "Passkeys" with "Add passkey", for every account; the way for one without a
 * password, whose provider checks no factor. The first passkey brings recovery codes, and the account is loaded again
 * (which lets the page give way to the app) only after "I have them".
 */
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import type { Me } from '../../api/client'

let me: Me | null = null

const { refresh, signOut, calls } = vi.hoisted(() => {
  const options = { challenge: 'AQID', rp: { name: 'nexlore', id: 'localhost' }, user: { id: 'BAUG', name: 'anna', displayName: 'Anna' }, pubKeyCredParams: [] }
  return {
    refresh: vi.fn(async () => null),
    signOut: vi.fn(async () => undefined),
    calls: {
      passkeys: vi.fn(async () => [] as unknown[]),
      passkeyBegin: vi.fn(async () => ({ options, token: 'step' })),
      passkeyFinish: vi.fn(async () => ({ uid: 'p1', name: 'Laptop', recovery_codes: ['aaaaa-bbbbb', 'ccccc-ddddd'] })),
    },
  }
})

vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key, i18n: { language: 'de' } }) }))
vi.mock('../../state/auth', () => ({ useAuth: () => ({ me, refresh, signOut, setAppearance: async () => undefined }) }))
vi.mock('../../api/client', async (actual) => {
  const real = await actual<typeof import('../../api/client')>()
  return { ...real, securityCalls: { ...real.securityCalls, ...calls } }
})

import { SecondFactorFirst } from './SecondFactorFirst'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const ME = {
  id: 1, name: 'anna', display_name: 'Anna', role: 'member', sign_in: 'password', two_factor: false,
  two_factor_recovery_left: 0, factor_state: 'required', passkeys: 0, passkeys_can_add: true,
  second_factor_setup_required: true,
} as unknown as Me

let root: Root
let host: HTMLDivElement

beforeEach(() => {
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
  // A browser that can do passkeys: a secure context, the API, and a device that makes one.
  Object.defineProperty(window, 'isSecureContext', { value: true, configurable: true })
  Object.defineProperty(window, 'PublicKeyCredential', { value: function PublicKeyCredential() {}, configurable: true })
  Object.defineProperty(navigator, 'credentials', {
    value: {
      create: vi.fn(async () => ({
        id: 'cred',
        rawId: new Uint8Array([1, 2, 3]).buffer,
        type: 'public-key',
        response: { clientDataJSON: new Uint8Array([4]).buffer, attestationObject: new Uint8Array([5]).buffer, getTransports: () => ['internal'] },
        getClientExtensionResults: () => ({}),
        authenticatorAttachment: 'platform',
      })),
      get: vi.fn(),
    },
    configurable: true,
  })
})

afterEach(() => {
  act(() => root.unmount())
  host.remove()
  document.body.innerHTML = ''
  me = null
  vi.clearAllMocks()
})

async function show(): Promise<void> {
  act(() => root.render(<MemoryRouter><SecondFactorFirst /></MemoryRouter>))
  await act(async () => {
    await Promise.resolve()
  })
}

const byTest = (id: string) => document.querySelector<HTMLElement>(`[data-testid="${id}"]`)

async function click(element: Element | null | undefined): Promise<void> {
  if (!element) throw new Error('nothing to click')
  await act(async () => {
    ;(element as HTMLElement).click()
  })
}

async function type(id: string, value: string): Promise<void> {
  const field = byTest(id) as HTMLInputElement
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!
  await act(async () => {
    setter.call(field, value)
    field.dispatchEvent(new Event('input', { bubbles: true }))
  })
}

describe('the page that requires a second factor', () => {
  it('shows the box "Passkeys" with "Add passkey" beside the authenticator app', async () => {
    me = ME
    await show()
    expect(byTest('second-factor')).not.toBeNull()
    expect(byTest('totp-setup')).not.toBeNull()
    expect(byTest('passkeys')).not.toBeNull()
    expect(byTest('passkey-add')).not.toBeNull()
  })

  it('points an account without a password to the passkey, with no authenticator app to set up', async () => {
    me = { ...ME, sign_in: 'oidc' } as Me
    await show()
    expect(byTest('factor-at-provider')?.textContent).toBe('account.factorPasskeyHere')
    expect(byTest('totp-setup')).toBeNull()
    expect(byTest('passkey-add')).not.toBeNull()
  })

  it('shows the codes of the first passkey and loads the account again only after "I have them"', async () => {
    me = ME
    await show()
    await click(byTest('passkey-add'))
    await type('own-password', 'geheim-und-lang')
    const dialog = byTest('passkey-add-dialog') as HTMLElement
    await click([...dialog.querySelectorAll('button')].find((entry) => entry.textContent?.trim() === 'account.passkeyAdd'))
    await act(async () => {
      await Promise.resolve()
    })
    expect(calls.passkeyFinish).toHaveBeenCalled()
    expect(document.body.textContent).toContain('aaaaa-bbbbb')
    expect(refresh).not.toHaveBeenCalled()
    await click(byTest('recovery-codes-done'))
    expect(refresh).toHaveBeenCalledTimes(1)
  })
})
