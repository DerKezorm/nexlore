/**
 * nexlore's side of the shared module immich (`vendor/neximmich`) in the page: its client for the module's routes
 * (`/api/immich`, with the tab in every request), what the page knows of the account's connection (`useImmich`, asked
 * once per account and kept up to date by the card under Mein Konto › Verbindungen), and taking the chosen files
 * (`takeFromImmich`). "Aus Immich" shows only while the connection says `connected`.
 */
import { useEffect, useSyncExternalStore } from 'react'

import { api, ApiError, type Uploaded } from '../api/client'
import { useAuth } from '../state/auth'
import { IMMICH_BASE, type ImmichAsset, type ImmichForm, type ImmichRequest, type ImmichState } from '../vendor/neximmich'

export const immichRequest: ImmichRequest = <T,>(path: string, init: Parameters<ImmichRequest>[1] = {}) =>
  api<T>(path, { method: init.method, body: init.body, query: init.query })

let known: ImmichState | null = null
let owner: number | null = null
let asking: Promise<void> | null = null
const listeners = new Set<() => void>()

function publish(): void {
  for (const listener of listeners) listener()
}

/** The connection as the server says it now (and everybody who shows "Aus Immich" hears it). */
export function keepImmich(state: ImmichState | null): void {
  known = state
  publish()
}

/** Asks the server once per account (again with `fresh`); a refusal leaves "Aus Immich" away. */
export function loadImmich(fresh = false): Promise<void> {
  if (asking && !fresh) return asking
  const asked = owner
  asking = immichRequest<ImmichState>(IMMICH_BASE).then(
    (state) => void (owner === asked && keepImmich(state)),
    () => void (owner === asked && keepImmich(null)),
  )
  return asking
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

/** Hears every change of the connection (the editor builds its "/" menu again); gives the way to stop. */
export function onImmichChange(listener: () => void): () => void {
  return subscribe(listener)
}

/** Whether "Aus Immich" may be offered right now (for the editor, outside of React). */
export function immichConnected(): boolean {
  return known?.state === 'connected'
}

/** The account's connection, or null while it is not known (or Immich is not there for it). */
export function useImmich(): ImmichState | null {
  const { me } = useAuth()
  const id = me?.id ?? null
  useEffect(() => {
    if (id === owner && (asking || id === null)) return
    owner = id
    asking = null
    keepImmich(null)
    if (id !== null) void loadImmich()
  }, [id])
  return useSyncExternalStore(subscribe, () => (owner === id ? known : null))
}

/** Forgets what the page knew (another account, the tests). */
export function forgetImmich(): void {
  known = null
  owner = null
  asking = null
  publish()
}

/** Where a file from Immich goes: beside a note (linked in it) or onto a canvas (a card shows it). */
export type ImmichPlace = { note: string } | { canvas: string }

/**
 * The chosen files, one after the other (the server fetches each from Immich and keeps it the way of an upload):
 * what came, in the order chosen, null where one was refused (`onRefused` says why).
 */
export async function takeFromImmich(
  assets: ImmichAsset[],
  form: ImmichForm,
  place: ImmichPlace,
  onRefused: (code: string, asset: ImmichAsset) => void,
): Promise<(Uploaded | null)[]> {
  const done: (Uploaded | null)[] = []
  for (const asset of assets) {
    try {
      done.push(await api<Uploaded>(`${IMMICH_BASE}/assets/${encodeURIComponent(asset.id)}/take`, { method: 'POST', body: { form, target: place } }))
    } catch (error) {
      onRefused(error instanceof ApiError ? error.code : 'internal_error', asset)
      done.push(null)
    }
  }
  return done
}
