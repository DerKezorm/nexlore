/**
 * My account with sign-in providers: the box of the shared sign-in module under Security (how an account proves itself
 * before it links another provider), and the way to a fresh sign-in for an account without a password, under a refused
 * change of the profile and inside the dialogs of the security boxes (konten 1.5.0). Real words, the server put in here.
 */
import { act, type ReactNode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

const scene = vi.hoisted(() => ({ me: null as unknown, refreshed: 0 }))
vi.mock('../../state/auth', () => ({
  useAuth: () => ({ status: 'signedIn', me: scene.me, refresh: async () => void scene.refreshed++, setLanguage: async () => undefined, signOut: async () => undefined }),
}))

import type { Me } from '../../api/client'
import i18n, { changeLanguage, startI18n } from '../../i18n'
import { ProfileCard, SecurityCard } from './AccountCards'
import { AreaContent } from './SettingsAreas'

type Reply = { status: number; body?: unknown }
type Handler = (method: string, path: string, body: Record<string, unknown>) => Reply | null

const WITH = {
  id: 1, name: 'robin', display_name: 'Robin', role: 'member', sign_in: 'password', email: 'robin@example.com', language: '', avatar: null,
  two_factor: true, two_factor_recovery_left: 5, factor_state: 'on', passkeys: 0, passkeys_can_add: true, new_sign_in_mail: true, min_password: 12,
} as unknown as Me
const WITHOUT = { ...WITH, sign_in: 'oidc' } as Me

/** A row of the server's answer (`linking.overview`), as an account with a password has it. */
const row = (change: Record<string, unknown>) => ({ managed: '', linked: false, only: false, confirm: 'password', confirm_label: '', ...change })
const refusal = (status: number, code: string, values: object = {}): Reply => ({ status, body: { detail: { code, message: '', ...values } } })
const FRESH = refusal(403, 'fresh_sign_in_required', { minutes: 5, providers: [{ slug: 'entra', label: 'Microsoft' }] })

let root: Root
let host: HTMLDivElement
const assign = vi.fn()

async function settle() {
  for (let i = 0; i < 12; i++) await act(async () => await Promise.resolve())
}

/** The card at an address of the page (`here` is what the browser shows; the router knows the same). */
async function show(card: ReactNode, handler: Handler, here = '/settings/security') {
  const url = new URL(here, 'http://localhost')
  vi.stubGlobal('location', { assign, origin: url.origin, href: url.href, pathname: url.pathname, search: url.search })
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const body = typeof init?.body === 'string' ? (JSON.parse(init.body) as Record<string, unknown>) : {}
    const answer = handler(init?.method ?? 'GET', new URL(String(input), 'http://localhost').pathname, body) ?? { status: 200, body: [] }
    return new Response(answer.body === undefined ? null : JSON.stringify(answer.body), { status: answer.status, headers: { 'Content-Type': 'application/json' } })
  }))
  await act(async () => root.render(<MemoryRouter initialEntries={[here]}>{card}</MemoryRouter>))
  await settle()
}

const list = () => host.querySelector<HTMLElement>('[data-testid="my-providers"]')!
const dialog = () => document.querySelector<HTMLElement>('[role="dialog"]')
const again = () => document.querySelector<HTMLElement>('[data-testid="sign-in-again"]')
const names = () => [...list().querySelectorAll('button')].map((entry) => entry.getAttribute('aria-label') ?? entry.textContent)
const times = (text: string) => document.body.textContent!.split(text).length - 1

async function click(target: Element | null | undefined) {
  expect(target).toBeTruthy()
  await act(async () => void (target as HTMLElement).click())
  await settle()
}
async function type(input: HTMLInputElement | null | undefined, value: string) {
  expect(input).toBeTruthy()
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value)
    input!.dispatchEvent(new Event('input', { bubbles: true }))
  })
}
async function submit(form: HTMLFormElement | null | undefined) {
  expect(form).toBeTruthy()
  await act(async () => void form!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })))
  await settle()
}
/** Presses the button of the open dialog that does it: the last one. */
const confirm = () => click([...dialog()!.querySelectorAll<HTMLButtonElement>('button')].filter((entry) => !entry.closest('[data-testid="sign-in-again"]')).at(-1))

const nothing = () => vi.stubGlobal('fetch', vi.fn(async () => new Response('[]', { status: 200, headers: { 'Content-Type': 'application/json' } })))
beforeAll(async () => {
  // jsdom has no passkeys; without them the box shows no button.
  Object.defineProperty(window, 'isSecureContext', { value: true, configurable: true })
  Object.defineProperty(window, 'PublicKeyCredential', { value: function PublicKeyCredential() {}, configurable: true })
  Object.defineProperty(navigator, 'credentials', { value: {}, configurable: true })
  nothing()
  await startI18n()
})
beforeEach(async () => {
  nothing()
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  await changeLanguage('en')
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
  assign.mockReset()
  scene.refreshed = 0
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
  vi.unstubAllGlobals()
})

describe('the providers of the own account', () => {
  it('link with the password: a wrong one is said in the dialog, the right one leads to the provider', async () => {
    const sent: unknown[] = []
    await show(<SecurityCard me={WITH} />, (method, path, body) => {
      if (path === '/api/oidc/me') return { status: 200, body: [row({ slug: 'authentik', label: 'authentik', linked: true }), row({ slug: 'entra', label: 'Microsoft' })] }
      if (path !== '/api/oidc/entra/link' || method !== 'POST') return null
      sent.push(body)
      return body.password === 'secret words' ? { status: 200, body: { url: 'https://login.example.com/authorize' } } : refusal(401, 'wrong_password')
    })
    expect(names()).toEqual(['Unlink: authentik', 'Link: Microsoft'])
    await click(list().querySelector('button[aria-label="Link: Microsoft"]'))
    await type(dialog()!.querySelector<HTMLInputElement>('input[type="password"]'), 'not mine')
    await confirm()
    expect(dialog()!.querySelector('[role="alert"]')!.textContent).not.toBe('')
    expect(assign).not.toHaveBeenCalled()
    await type(dialog()!.querySelector<HTMLInputElement>('input[type="password"]'), 'secret words')
    await confirm()
    expect(sent).toEqual([{ password: 'not mine' }, { password: 'secret words' }])
    expect(assign.mock.calls).toEqual([['https://login.example.com/authorize']])
  })

  it('link without a password: none is asked, the dialog names the provider that confirms, the last way in stays', async () => {
    const sent: unknown[] = []
    const confirmed = { confirm: 'provider', confirm_label: 'authentik' }
    await show(<SecurityCard me={WITHOUT} />, (_method, path, body) => {
      if (path === '/api/oidc/me')
        return { status: 200, body: [row({ slug: 'authentik', label: 'authentik', linked: true, only: true, ...confirmed }), row({ slug: 'entra', label: 'Microsoft', ...confirmed })] }
      if (path !== '/api/oidc/entra/link') return null
      sent.push(body)
      return { status: 200, body: { url: 'https://auth.example.com/authorize' } }
    })
    expect(list().textContent).toContain(i18n.t('oidc.account.textProvider', { name: 'authentik' }))
    expect(list().textContent).toContain(i18n.t('oidc.account.only', { name: 'authentik' }))
    expect(names()).toEqual(['Link: Microsoft'])
    await click(list().querySelector('button[aria-label="Link: Microsoft"]'))
    expect(dialog()!.textContent).toContain(i18n.t('oidc.account.confirmFirst', { name: 'authentik' }))
    expect(dialog()!.querySelector('input')).toBeNull()
    await confirm()
    expect(sent).toEqual([{ password: '' }])
    expect(assign.mock.calls).toEqual([['https://auth.example.com/authorize']])
  })

  it('say after the way back what came of it, once: linked by its name, or why not', async () => {
    const answer: Handler = (_method, path) => (path === '/api/oidc/me' ? { status: 200, body: [row({ slug: 'entra', label: 'Microsoft', linked: true })] } : null)
    await show(<SecurityCard key="linked" me={WITH} />, answer, '/settings/security?linked=entra')
    expect(times(i18n.t('oidc.account.linkedTo', { name: 'Microsoft' }))).toBe(1)
    act(() => root.unmount())
    root = createRoot(host)
    await show(<SecurityCard key="refused" me={WITH} />, answer, '/settings/security?error=oidc_confirm_mismatch')
    expect(times(i18n.t('oidc.error.oidc_confirm_mismatch'))).toBe(1)
  })

  it('unlink at once, say so and load the account again', async () => {
    let linked = true
    await show(<SecurityCard me={WITH} />, (method, path) => {
      if (path === '/api/oidc/me') return { status: 200, body: [row({ slug: 'authentik', label: 'authentik', linked })] }
      if (path !== '/api/oidc/authentik/link' || method !== 'DELETE') return null
      linked = false
      return { status: 200, body: {} }
    })
    await click(list().querySelector('button[aria-label="Unlink: authentik"]'))
    expect(list().textContent).toContain(i18n.t('oidc.account.unlinkedFrom', { name: 'authentik' }))
    expect(names()).toEqual(['Link: authentik'])
    expect(scene.refreshed).toBe(1)
  })
})

describe('an account without a password that has to sign in again first', () => {
  const refuse: Handler = (method, path) => {
    if (path === '/api/oidc/me') return { status: 200, body: [] }
    if ((path === '/api/me/profile' && method === 'PUT') || path === '/api/me/email/provider' || path.includes('recovery') || path.includes('passkeys/begin')) return FRESH
    return null
  }

  it('gets the button to its provider under a refused username or address, and comes back to this page', async () => {
    for (const field of ['username', 'email']) {
      await show(<ProfileCard key={field} me={WITHOUT} />, refuse, '/settings/profile')
      expect(again()).toBeNull()
      const input = host.querySelector<HTMLInputElement>(`input[autocomplete="${field}"]`)
      await type(input, field === 'email' ? 'new@example.com' : 'robin.new')
      await submit(input!.form)
      expect(times(i18n.t('account.error.fresh_sign_in_needed'))).toBe(1)
      expect(again()!.textContent).toBe('Sign in with Microsoft')
      assign.mockReset()
      await click(again()!.querySelector('button'))
      expect(assign.mock.calls).toEqual([['/api/oidc/entra/start?next=%2Fsettings%2Fprofile&fresh=1']])
    }
  })

  it('gets it after taking the offered address too, and nothing after another refusal', async () => {
    const offered = { ...WITHOUT, provider_email: 'robin@work.example.com', provider_email_from: 'Microsoft' } as Me
    const take = () => click([...host.querySelectorAll('[data-testid="mail-offer"] button')].find((entry) => entry.textContent?.trim() === i18n.t('account.providerEmailTake')))
    await show(<ProfileCard key="fresh" me={offered} />, refuse, '/settings/profile')
    await take()
    expect(again()!.textContent).toBe('Sign in with Microsoft')
    await show(<ProfileCard key="other" me={offered} />, (_method, path) => (path === '/api/me/email/provider' ? refusal(409, 'email_taken') : null), '/settings/profile')
    await take()
    expect(host.querySelector('[role="alert"]')).toBeTruthy()
    expect(again()).toBeNull()
  })

  it('gets it inside the dialogs of Security, back without what an earlier return left in the address', async () => {
    for (const [open, key] of [
      [() => host.querySelector('[data-testid="recovery-codes-new"]'), 'codes'],
      [() => [...host.querySelectorAll('button')].find((entry) => entry.textContent?.trim() === i18n.t('account.passkeyAdd')), 'passkey'],
    ] as const) {
      await show(<SecurityCard key={key} me={WITHOUT} />, refuse, '/settings/security?linked=entra&part=1')
      await click(open())
      await confirm()
      expect(dialog()!.contains(again()), key).toBe(true)
      expect(times(i18n.t('account.error.fresh_sign_in_needed')), key).toBe(1)
      assign.mockReset()
      await click(again()!.querySelector('button'))
      expect(assign.mock.calls).toEqual([['/api/oidc/entra/start?next=%2Fsettings%2Fsecurity%3Fpart%3D1&fresh=1']])
      act(() => root.unmount())
      root = createRoot(host)
    }
  })
})

describe('an operator without a password that has to sign in again first', () => {
  const BACKUP = { name: 'one.zip', size: 10, created: '2026-12-01T03:00:00Z', kind: 'manual', note: '', version: '1', uploaded: false, locked: false, readable: true, facts: {} }
  const KIM = {
    id: 2, name: 'kim', display_name: 'Kim', role: 'member', sign_in: 'password', email: 'kim@example.com', email_confirmed: true, language: '', two_factor: false, avatar: null,
    created_at: '2026-11-02T10:00:00Z', last_seen_at: null, spaces: 2, locked: false, providers: [], has_password: true, storage_used: 2048,
  }
  /** The operator's pages read; every change is refused for want of a fresh sign-in. */
  const refused: Handler = (method, path) => {
    if (method !== 'GET') return FRESH
    if (path === '/api/accounts') return { status: 200, body: [KIM] }
    if (path.startsWith('/api/devices/')) return { status: 200, body: { count: 0, devices: [] } }
    if (path === '/api/server/sign-in') return { status: 200, body: { password_login: true, factor_required: true, passkeys_allowed: true, passkeys: 0 } }
    if (path.endsWith('/admin/keys')) return { status: 200, body: { keys: [] } }
    if (path.endsWith('/authentik/address')) return { status: 200, body: { public_url: '', origin: 'https://lore.example.com', seen: 'https://lore.example.com', proposal: '', local: false, count: 0, hand: 0 } }
    if (path === '/api/server/sign-in/readiness') return { status: 500, body: {} }
    if (path === '/api/server/storage') return { status: 200, body: { app: 'nexlore', used: 0, parts: [], complete: true, total: 0, disk_used: 0, free: 0, nearly_full: false, where: {}, network: [] } }
    if (path === '/api/server/storage/backups')
      return { status: 200, body: { schedule: { every: 'daily', time: '03:00', keep: 7 }, zone: 'UTC', last: null, count: 1, kept: 0, failure: null, running: false, restore_failure: null, restored: null, restore: 'restart', download_password: false, backups: [BACKUP] } }
    return null
  }
  const last = (place: string) => click([...document.querySelectorAll(`${place} button`)].at(-1))

  async function open(area: 'accounts' | 'sign-in' | 'storage') {
    scene.me = { ...WITHOUT, role: 'operator' }
    await show(<AreaContent area={area} />, refused, `/settings/${area}?linked=entra`)
    expect(again()).toBeNull()
  }
  async function leads(area: string) {
    assign.mockReset()
    await click(again()?.querySelector('button'))
    expect(assign.mock.calls).toEqual([[`/api/oidc/entra/start?next=%2Fsettings%2F${area}&fresh=1`]])
  }

  it('finds the way to the provider in the dialogs of an account', async () => {
    await open('accounts')
    await click(document.querySelector('[data-testid="account-manage"]'))
    await click(document.querySelector('[data-testid="manage-dialog"] [data-testid="manage-account.resetLink"]'))
    await submit(document.querySelector<HTMLFormElement>('[data-testid="reset-link-dialog"] form'))
    expect(document.querySelector('[data-testid="reset-link-dialog"]')!.contains(again())).toBe(true)
    await leads('accounts')
  })

  it('finds it where the second factor stops being required', async () => {
    await open('sign-in')
    await click(document.querySelector('[data-testid="sign-in-factor"]'))
    await last('[data-testid="sign-in-factor-off"]')
    await leads('sign-in')
  })

  it('finds it where a backup is to be deleted', async () => {
    await open('storage')
    await last('[data-testid="backup-one.zip"]')
    await last('[data-testid="backup-confirm-delete"]')
    await leads('storage')
  })
})

describe('the words in French', () => {
  it('are there for everything the box says, formal', async () => {
    await changeLanguage('fr')
    for (const key of ['textProvider', 'textNone', 'confirmFirst', 'linkedTo', 'unlinkedFrom']) {
      const said = i18n.t(`oidc.account.${key}`, { name: 'Microsoft' })
      expect(said).not.toBe(i18n.getFixedT('en')(`oidc.account.${key}`, { name: 'Microsoft' }))
      expect(said).not.toMatch(/\b(tu|ton|ta|tes|toi)\b/i)
    }
  })
})
