/**
 * Designs from nexdesign in pages ("Einfügen › Design", module verbinden 0.5.0) over the server
 * (`backend/app/routers/designs.py`): whether nexdesign is connected, the search, the small picture of a design for the
 * dialog, putting a design into a page and taking a new picture of one ("Auffrischen").
 */
import { useEffect, useSyncExternalStore } from 'react'

import { api, ApiError } from '../api/client'
import { errorText } from '../lib/errors'
import { useAuth } from '../state/auth'
import type { PlacedDesign } from './line'

/** A design the search found. */
export type FoundDesign = { id: string; name: string; updated: string | null }

export const designsApi = {
  status: () => api<{ connected: boolean }>('/api/nexdesign/status'),
  search: (q: string) => api<{ designs: FoundDesign[]; more: boolean }>('/api/nexdesign/designs', { query: { q } }),
  /** The small picture of a design's first page (a JPEG the server checked), for the dialog's list. */
  pictureUrl: (design: string) => `/api/nexdesign/designs/${encodeURIComponent(design)}/picture`,
  /** A design into the page (or, with `href`, a new picture of the design with that link: "Auffrischen"). */
  place: (note: string, design: string, href?: string) =>
    api<PlacedDesign>('/api/nexdesign/designs', { method: 'POST', body: { note, design, href: href ?? null } }),
}

/** Where Mein Konto › Verbindungen shows the card of nexdesign (module verbinden). */
export const CONNECTION_CARD = '/settings/connections#nexdesign'

/** What a refusal around nexdesign means in the page (the sentences of the server's codes). */
export function designProblem(error: unknown): string {
  return errorText(error instanceof ApiError ? error.code : 'internal_error', error instanceof ApiError ? error.values : {})
}

// --- Whether nexdesign is connected, asked once per account ---------------------------------------------------------

let connected: boolean | null = null
let owner: number | null = null
let asking = false
const listeners = new Set<() => void>()

function publish(): void {
  for (const listener of listeners) listener()
}

function ask(id: number): void {
  if (asking) return
  asking = true
  designsApi.status().then(
    (answer) => {
      asking = false
      if (owner !== id) return
      connected = answer.connected
      publish()
    },
    () => {
      asking = false
    },
  )
}

/** Forgets what the page knew (another account, the tests). */
export function forgetDesignsStatus(): void {
  connected = null
  owner = null
  asking = false
  publish()
}

/**
 * Whether nexdesign is connected to the signed-in account (null while not known): "Auffrischen" shows only then (a new
 * picture goes over the connection of the one who clicks).
 */
export function useDesignsConnected(): boolean | null {
  const { me } = useAuth()
  const id = me?.id ?? null
  useEffect(() => {
    if (id === null) return
    if (owner !== id) {
      owner = id
      connected = null
      publish()
    }
    if (connected === null) ask(id)
  }, [id])
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    () => (owner === id ? connected : null),
  )
}
