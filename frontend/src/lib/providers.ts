/**
 * The ways to a sign-in provider: where its button leads, and the fresh sign-in an account without a password needs
 * before a change the server refused (`fresh_sign_in_required`, `deps.fresh_from_provider`).
 */
import type { FreshSignIn } from '../vendor/nexkonten/SecurityBoxes'

/** Leaves for another page. A function of its own, so that a test can see where a button leads. */
export function go(url: string): void {
  window.location.assign(url)
}

/** Where a provider's button leads: its start, with the invitation or the page to land on afterwards. `fresh`: the
 * provider asks for the sign-in again instead of passing its running session through. */
export function startAddress(slug: string, { invite, next, fresh }: { invite?: string; next?: string; fresh?: boolean } = {}): string {
  const asked: string[] = []
  if (invite) asked.push(`invite=${encodeURIComponent(invite)}`)
  else if (next && next !== '/') asked.push(`next=${encodeURIComponent(next)}`)
  if (fresh) asked.push('fresh=1')
  return `/api/oidc/${encodeURIComponent(slug)}/start${asked.length ? `?${asked.join('&')}` : ''}`
}

/** This page, to come back to; without what an earlier way back from a provider left in its address. */
function here(): string {
  const { pathname, search } = window.location
  const query = new URLSearchParams(search)
  query.delete('linked')
  query.delete('error')
  const rest = query.toString()
  return rest ? `${pathname}?${rest}` : pathname
}

/** The providers of the account where a refused change is about a fresh sign-in, there and back to this page; nothing
 * for every other refusal. */
export function signInAgain(error: unknown, t: (key: string, values?: Record<string, unknown>) => string): FreshSignIn[] {
  const { code, values } = (error ?? {}) as { code?: unknown; values?: { providers?: unknown } }
  if (code !== 'fresh_sign_in_required' || !Array.isArray(values?.providers)) return []
  return (values.providers as { slug: string; label: string }[]).map(({ slug, label }) => ({
    key: slug,
    label: t('oidc.login.button', { name: label }),
    go: () => go(startAddress(slug, { next: here(), fresh: true })),
  }))
}
