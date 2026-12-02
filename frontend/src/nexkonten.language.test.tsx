// Vorlage nexkonten 1.2.0
/**
 * Since 1.2.0: the field language of the profile shows the language the account keeps, the same in every app: ""
 * shows "As the browser" (account.languageBrowser), never the language the page happens to be in (found 29.11.2026:
 * seven apps showed i18n.language, so "Sprache: Deutsch" stood above an account that kept none, and its mails went out
 * in English). Copied once by the module's `tools/sync.py` to `frontend/src/nexkonten.language.test.tsx`; then the
 * app's file. Fill in the places marked APP; needs vitest's `environment: 'jsdom'`.
 */
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'

import { LANGUAGE_BROWSER, languageField } from './vendor/nexkonten/konten'
// APP: the app's i18n instance after its set-up (with the module's files merged into the resources).
import i18n, { changeLanguage, startI18n } from './i18n'
import type { Me } from './api/client'

// nexlore: the card Profile takes the account as a prop; saving the language goes through useAuth.
vi.mock('./state/auth', async (original) => ({
  ...(await original<typeof import('./state/auth')>()),
  useAuth: () => ({ me: null, status: 'signedIn', setLanguage: async () => undefined }),
}))

beforeAll(async () => {
  await startI18n()
})

afterEach(async () => {
  vi.unstubAllGlobals()
  await changeLanguage('en')
})

/** What APP_PROFILE_LANGUAGE gives back: the field's select as the app shows it, and how to take the page away. */
type ShownField = { select: HTMLSelectElement; unmount: () => void }

// APP: show the app's page Profile (as the app does, its own components) for a signed-in account that keeps `kept`
// as its language ("" for none) while the page itself is in `page` (i18n.changeLanguage(page) before), and return the
// select of the field language. null until the app fills it in: then the tests below fail and say so.
const APP_PROFILE_LANGUAGE: ((kept: string, page: string) => Promise<ShownField>) | null = async (kept, page) => {
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  // The added languages (/api/locales) and the linked providers: none.
  vi.stubGlobal('fetch', vi.fn(async () => new Response('[]', { status: 200, headers: { 'Content-Type': 'application/json' } })))
  await changeLanguage(page)
  const me = {
    id: 1, name: 'anna', display_name: 'Anna', email: 'anna@example.com', role: 'member', sign_in: 'password',
    language: kept, two_factor: false, two_factor_recovery_left: 0,
  } as unknown as Me
  const { ProfileCard } = await import('./pages/settings/AccountCards')
  const box = document.createElement('div')
  document.body.append(box)
  const root = createRoot(box)
  await act(async () => root.render(<MemoryRouter><ProfileCard me={me} /></MemoryRouter>))
  for (let i = 0; i < 6; i++) await act(async () => await Promise.resolve())
  const label = [...box.querySelectorAll('label')].find((entry) => entry.textContent === i18n.t('account.language'))
  const select = label ? (document.getElementById(label.htmlFor) as HTMLSelectElement | null) : null
  if (!select) throw new Error('no field labelled account.language on the card Profile')
  return {
    select,
    unmount: () => {
      act(() => root.unmount())
      box.remove()
    },
  }
}

const words = (key: string): string => i18n.t(key)

describe('languageField (nexkonten 1.2.0)', () => {
  const options = [
    { code: 'de', name: 'Deutsch' },
    { code: 'en', name: 'English' },
    { code: 'nl', name: 'Nederlands', added: true },
  ]

  it('shows "As the browser" first and as the value of an account that keeps no language', () => {
    const field = languageField('', options, words)
    expect(field.value).toBe(LANGUAGE_BROWSER)
    expect(field.choices[0]).toEqual({ value: LANGUAGE_BROWSER, label: i18n.t('account.languageBrowser') })
  })

  it('shows the kept language, a regional one by its main language, an unknown one as it is', () => {
    expect(languageField('en', options, words).value).toBe('en')
    expect(languageField('de-AT', options, words).value).toBe('de')
    const unknown = languageField('pl', options, words)
    expect(unknown.value).toBe('pl')
    expect(unknown.choices.map((choice) => choice.value)).toContain('pl')
  })

  it("marks a language the operator added", () => {
    const added = languageField('', options, words).choices.find((choice) => choice.value === 'nl')
    expect(added?.label).toBe(`Nederlands ${i18n.t('account.languageByOperator')}`)
  })
})

describe("the app's field language (nexkonten 1.2.0)", () => {
  const show = async (kept: string, page: string): Promise<ShownField> => {
    if (!APP_PROFILE_LANGUAGE) throw new Error('APP: fill in APP_PROFILE_LANGUAGE')
    return APP_PROFILE_LANGUAGE(kept, page)
  }

  it('shows "As the browser" for an account that keeps no language, whatever the page speaks', async () => {
    for (const page of ['de', 'en']) {
      const { select, unmount } = await show('', page)
      try {
        expect(select.value, `page in ${page}`).toBe(LANGUAGE_BROWSER)
        expect(select.selectedOptions[0]?.textContent, `page in ${page}`).toBe(i18n.t('account.languageBrowser'))
      } finally {
        unmount()
      }
    }
  })

  it("shows the language the account keeps, not the page's", async () => {
    const { select, unmount } = await show('en', 'de')
    try {
      expect(select.value).toBe('en')
    } finally {
      unmount()
    }
  })
})

describe('saving "As the browser" (nexlore)', () => {
  it('lets the page follow the browser again and forgets the choice kept in this browser', async () => {
    vi.stubGlobal('navigator', { ...navigator, languages: ['de-AT', 'en'], language: 'de-AT' })
    await changeLanguage('en')
    expect(localStorage.getItem('nexlore.language')).toBe('en')
    await changeLanguage(LANGUAGE_BROWSER)
    expect(i18n.language).toBe('de')
    expect(document.documentElement.lang).toBe('de')
    expect(localStorage.getItem('nexlore.language')).toBeNull()
  })
})
